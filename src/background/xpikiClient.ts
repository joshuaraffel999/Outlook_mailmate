import type { AIConfig, Recipient, SenderProfile, XPIKIModelInfo } from '../shared/types';
import { renderTemplate } from '../shared/templateEngine';

export interface TailorResult {
  subject: string;
  body: string;
  modelUsed: string;
}

export function normalizeBaseUrl(baseUrl?: string): string {
  const cleaned = (baseUrl || 'https://api.xpiki.com/v1').trim().replace(/\/+$/, '');
  return cleaned || 'https://api.xpiki.com/v1';
}

export function parseTailoredOutput(
  rawContent: string,
  fallbackSubject: string,
): { subject: string; body: string } {
  const trimmed = (rawContent ?? '').trim();
  if (!trimmed) {
    throw new Error('AI returned an empty response.');
  }

  // 1. Try extracting JSON inside fenced code blocks or raw JSON object
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const jsonStart = candidate.indexOf('{');
  const jsonEnd = candidate.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(candidate.slice(jsonStart, jsonEnd + 1)) as {
        subject?: unknown;
        body?: unknown;
      };
      const body = typeof parsed.body === 'string' ? parsed.body.trim() : '';
      const subject =
        typeof parsed.subject === 'string' && parsed.subject.trim()
          ? parsed.subject.trim()
          : fallbackSubject;
      if (body) {
        return { subject, body };
      }
    } catch {
      // Fall through to Subject:/Body: heuristic
    }
  }

  // 2. Fallback: parse "Subject: ..." header + remaining body
  const subjectLineMatch = trimmed.match(/^subject\s*:\s*(.+?)\r?\n+([\s\S]+)$/i);
  if (subjectLineMatch) {
    return {
      subject: subjectLineMatch[1].trim(),
      body: subjectLineMatch[2].replace(/^body\s*:\s*/i, '').trim(),
    };
  }

  // 3. Final fallback: treat entire output as body
  return {
    subject: fallbackSubject,
    body: trimmed,
  };
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxAttempts = 3,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        if (attempt < maxAttempts) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const delayMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 10_000)
              : 1000 * Math.pow(2, attempt - 1);
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Network error contacting XPIKI API');
}

export async function listXpikiModels(
  baseUrl: string,
  apiKey: string,
): Promise<XPIKIModelInfo[]> {
  if (!apiKey.trim()) {
    throw new Error('Please enter your XPIKI API key first.');
  }
  const url = `${normalizeBaseUrl(baseUrl)}/models`;
  const res = await fetchWithRetry(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey.trim()}`,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`XPIKI /models failed (${res.status}): ${errText.slice(0, 200) || res.statusText}`);
  }

  const json = (await res.json()) as { data?: Array<{ id?: string; owned_by?: string }> };
  const items = Array.isArray(json.data) ? json.data : [];
  return items
    .filter((m): m is { id: string; owned_by?: string } => typeof m?.id === 'string' && m.id.length > 0)
    .map((m) => ({ id: m.id, owned_by: m.owned_by }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function testXpikiConnection(
  baseUrl: string,
  apiKey: string,
  model: string,
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const start = Date.now();
  if (!apiKey.trim()) {
    return { ok: false, message: 'API key is required.', latencyMs: 0 };
  }

  const url = `${normalizeBaseUrl(baseUrl)}/chat/completions`;
  const res = await fetchWithRetry(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: model.trim() || 'gpt-4o-mini',
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        max_tokens: 16,
        temperature: 0,
      }),
    },
    2,
  );

  const latencyMs = Date.now() - start;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      ok: false,
      message: `HTTP ${res.status}: ${errText.slice(0, 240) || res.statusText}`,
      latencyMs,
    };
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const reply = data?.choices?.[0]?.message?.content?.trim() ?? 'Connected';
  return {
    ok: true,
    message: `Connected (${latencyMs}ms) — Model replied: "${reply.slice(0, 40)}"`,
    latencyMs,
  };
}

export interface TailorPromptBuildInput {
  masterSubject: string;
  masterBody: string;
  instructions?: string;
  additionalPrompt?: string;
  recipientPrompt?: string;
  recipient: Partial<Recipient>;
  sender?: Partial<SenderProfile>;
}

const GITHUB_SCAN_INTENT_RE =
  /\b(github|repo|repos|repository|repositories|readme|codebase|commit|commits|open[\s-]?source\s+project)\b/i;

/**
 * Returns true when the user's Additional Prompt (or per-recipient prompt) asks the AI
 * to inspect, scan, or reference the recipient's GitHub repositories.
 */
export function promptRequestsGitHubScan(
  additionalPrompt?: string,
  recipientPrompt?: string,
): boolean {
  const combined = `${additionalPrompt ?? ''} ${recipientPrompt ?? ''}`.trim();
  if (!combined) return false;
  return GITHUB_SCAN_INTENT_RE.test(combined);
}

/**
 * Builds the exact system & user prompts sent to XPIKI.
 * Exported as a pure function so both the UI "Preview Prompt" drawer and tests use the exact same output.
 */
export function buildTailorPrompts(input: TailorPromptBuildInput): {
  systemPrompt: string;
  userPrompt: string;
  renderedMasterSubject: string;
  renderedMasterBody: string;
} {
  const {
    masterSubject,
    masterBody,
    instructions = '',
    additionalPrompt = '',
    recipientPrompt = '',
    recipient,
    sender,
  } = input;

  const renderedMasterSubject = renderTemplate(masterSubject, { recipient, sender });
  const renderedMasterBody = renderTemplate(masterBody, { recipient, sender });

  const bio = (recipient.bioText ?? '').trim();
  const truncatedBio = bio.length > 10_000 ? `${bio.slice(0, 10_000)}\n...[truncated]` : bio;
  const customLines = Object.entries(recipient.customFields ?? {})
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `- ${k}: ${v}`)
    .join('\n');

  // Build structured GitHub repository digest only when fetched (triggered by Additional Prompt)
  const includeGitHubRepoAnalysis =
    Boolean(recipient.githubData) &&
    promptRequestsGitHubScan(additionalPrompt, recipientPrompt);
  let githubSection = '';
  if (includeGitHubRepoAnalysis && recipient.githubData) {
    const gh = recipient.githubData;
    const selectedRepos = gh.repos.filter((r) => r.selected !== false);
    const repoBlocks = selectedRepos.map((r) => {
      const meta = [r.language, r.stars > 0 ? `${r.stars} stars` : '', r.topics.length ? `topics: ${r.topics.join(', ')}` : '']
        .filter(Boolean)
        .join(' | ');
      const lines = [
        `- ${r.name}${meta ? ` (${meta})` : ''}`,
        r.description ? `  Description: ${r.description}` : '',
        r.readmeExcerpt ? `  README Highlight: ${r.readmeExcerpt}` : '',
      ].filter(Boolean);
      return lines.join('\n');
    });

    const headerBits = [
      `GitHub Username: @${gh.username} (${gh.profileUrl})`,
      gh.bio ? `GitHub Bio: ${gh.bio}` : '',
      gh.company ? `GitHub Company: ${gh.company}` : '',
      gh.location ? `GitHub Location: ${gh.location}` : '',
      `Public Repos: ${gh.publicRepos} | Followers: ${gh.followers}`,
    ].filter(Boolean);

    githubSection = [
      '\n=== GITHUB REPOSITORY ANALYSIS ===',
      ...headerBits,
      repoBlocks.length > 0 ? `Inspected Repositories:\n${repoBlocks.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  const senderSummary = sender
    ? [
        sender.name && `Name: ${sender.name}`,
        sender.title && `Title: ${sender.title}`,
        sender.company && `Company: ${sender.company}`,
        sender.email && `Email: ${sender.email}`,
        sender.phone && `Phone: ${sender.phone}`,
        sender.signature && `Preferred Signature:\n${sender.signature}`,
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  const hasCustomDirective = Boolean(additionalPrompt.trim() || recipientPrompt.trim());

  const systemPrompt = [
    'You are an expert email copywriter.',
    'Tailor the provided Master Email specifically for the recipient using their bio/resume, GitHub repositories, and profile.',
    'Keep the core intent, offer, and call-to-action from the Master Email intact, while naturally weaving in genuine, specific references from their bio/resume and inspected GitHub repositories when available.',
    hasCustomDirective
      ? 'CRITICAL: Strictly follow every requirement in the user\'s "ADDITIONAL PROMPT FROM USER" and "RECIPIENT-SPECIFIC INSTRUCTIONS" sections — they take top priority over generic style defaults.'
      : '',
    'Do NOT fabricate facts or repositories not present in the recipient bio, GitHub analysis, Master Email, or user prompt.',
    'Return ONLY a valid JSON object with exactly two string keys: "subject" and "body".',
    'The "body" must be plain email text with normal line breaks (no markdown bold/asterisks, no code fences).',
  ]
    .filter(Boolean)
    .join(' ');

  const userPrompt = [
    additionalPrompt.trim()
      ? `=== ADDITIONAL PROMPT FROM USER (STRICTLY FOLLOW) ===\n${additionalPrompt.trim()}\n`
      : '',
    recipientPrompt.trim()
      ? `=== RECIPIENT-SPECIFIC INSTRUCTIONS (STRICTLY FOLLOW) ===\n${recipientPrompt.trim()}\n`
      : '',
    '=== MASTER EMAIL ===',
    `Subject: ${renderedMasterSubject}`,
    `Body:\n${renderedMasterBody}`,
    instructions.trim() ? `\n=== TAILORING GUIDELINES ===\n${instructions.trim()}` : '',
    senderSummary ? `\n=== SENDER CONTACT INFO ===\n${senderSummary}` : '',
    '\n=== RECIPIENT PROFILE ===',
    `Name: ${recipient.name || '(Unknown)'}`,
    `Email: ${recipient.email || '(Unknown)'}`,
    recipient.githubUrl?.trim() ? `GitHub URL: ${recipient.githubUrl.trim()}` : '',
    customLines ? `Additional Fields:\n${customLines}` : '',
    truncatedBio ? `Bio / Resume:\n${truncatedBio}` : 'Bio / Resume: (None provided)',
    githubSection,
    '\nRespond strictly with JSON: {"subject": "...", "body": "..."}',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    systemPrompt,
    userPrompt,
    renderedMasterSubject,
    renderedMasterBody,
  };
}

export async function tailorEmailWithXpiki(params: {
  aiConfig: AIConfig;
  modelOverride?: string;
  masterSubject: string;
  masterBody: string;
  instructions: string;
  additionalPrompt?: string;
  recipientPrompt?: string;
  tailorWithoutBio?: boolean;
  recipient: Recipient;
  sender?: SenderProfile;
}): Promise<TailorResult> {
  const {
    aiConfig,
    modelOverride,
    masterSubject,
    masterBody,
    instructions,
    additionalPrompt = '',
    recipientPrompt = '',
    tailorWithoutBio = false,
    recipient,
    sender,
  } = params;

  const model = (modelOverride || aiConfig.defaultModel || 'gpt-4o-mini').trim();
  const effectiveRecipientPrompt = (recipientPrompt || recipient.customPrompt || '').trim();
  const { systemPrompt, userPrompt, renderedMasterSubject, renderedMasterBody } = buildTailorPrompts(
    {
      masterSubject,
      masterBody,
      instructions,
      additionalPrompt,
      recipientPrompt: effectiveRecipientPrompt,
      recipient,
      sender,
    },
  );

  // Fast template fallback only when recipient has no bio, customFields, or GitHub repos AND no explicit prompt/override
  const bio = (recipient.bioText ?? '').trim();
  const hasGitHubContext = Boolean(recipient.githubData && recipient.githubData.repos.some((r) => r.selected !== false));
  const hasRecipientInfo = Boolean(
    bio || hasGitHubContext || Object.keys(recipient.customFields ?? {}).length > 0,
  );
  const hasExplicitPrompt = Boolean(additionalPrompt.trim() || effectiveRecipientPrompt);
  if (!hasRecipientInfo && !hasExplicitPrompt && !tailorWithoutBio) {
    return {
      subject: renderedMasterSubject,
      body: renderedMasterBody,
      modelUsed: 'template-fallback (no bio)',
    };
  }

  if (!aiConfig.apiKey.trim()) {
    throw new Error('XPIKI API key is not configured. Open Settings to add your API key.');
  }

  const url = `${normalizeBaseUrl(aiConfig.baseUrl)}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${aiConfig.apiKey.trim()}`,
  };

  const makePayload = (useJsonMode: boolean) => ({
    model,
    temperature: Number.isFinite(aiConfig.temperature) ? aiConfig.temperature : 0.7,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
  });

  let res = await fetchWithRetry(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(makePayload(true)),
  });

  // Some models on unified gateways reject response_format: json_object -> retry cleanly without it
  if (res.status === 400) {
    res = await fetchWithRetry(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(makePayload(false)),
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`XPIKI API error (${res.status}): ${errText.slice(0, 260) || res.statusText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = data?.choices?.[0]?.message?.content ?? '';
  const parsed = parseTailoredOutput(raw, renderedMasterSubject);

  return {
    subject: parsed.subject,
    body: parsed.body,
    modelUsed: model,
  };
}

export interface AIParsedContact {
  email: string;
  name: string;
  bioText: string;
  customFields: Record<string, string>;
}

/**
 * Optional XPIKI AI fallback parser for heavily unstructured pasted notes/text.
 */
export async function parseContactsWithXpiki(
  aiConfig: AIConfig,
  rawText: string,
): Promise<AIParsedContact[]> {
  if (!aiConfig.apiKey.trim()) {
    throw new Error('XPIKI API key is not configured. Open Settings to add your API key.');
  }

  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const truncated = trimmed.length > 24_000 ? trimmed.slice(0, 24_000) : trimmed;
  const model = (aiConfig.defaultModel || 'gpt-4o-mini').trim();
  const url = `${normalizeBaseUrl(aiConfig.baseUrl)}/chat/completions`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${aiConfig.apiKey.trim()}`,
  };

  const payload = {
    model,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content:
          'Extract every email recipient from the provided text. Return ONLY a JSON object of the form {"contacts":[{"email":"...","name":"...","bioText":"...","location":"...","company":"..."}]}. Omit entries without a valid email address. Do not invent facts.',
      },
      {
        role: 'user',
        content: truncated,
      },
    ],
    response_format: { type: 'json_object' },
  };

  let res = await fetchWithRetry(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (res.status === 400) {
    const { response_format: _rf, ...withoutRf } = payload;
    res = await fetchWithRetry(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(withoutRf),
    });
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`XPIKI smart parse failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = (data?.choices?.[0]?.message?.content ?? '').trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return [];

  const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
    contacts?: Array<Record<string, unknown>>;
  };
  const list = Array.isArray(parsed.contacts) ? parsed.contacts : [];
  const results: AIParsedContact[] = [];

  for (const item of list) {
    const email = typeof item.email === 'string' ? item.email.trim().toLowerCase() : '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const bioText = typeof item.bioText === 'string' ? item.bioText.trim() : '';
    const customFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(item)) {
      if (k === 'email' || k === 'name' || k === 'bioText') continue;
      if (typeof v === 'string' && v.trim()) {
        customFields[k.toLowerCase()] = v.trim();
      }
    }
    results.push({ email, name, bioText, customFields });
  }
  return results;
}
