import type {
  GitHubEnrichment,
  GitHubInspectOptions,
  GitHubRateLimitInfo,
  GitHubRepoSummary,
} from '../shared/types';

export const DEFAULT_GITHUB_OPTIONS: GitHubInspectOptions = {
  enabled: true,
  maxRepos: 5,
  includeReadme: true,
  skipForks: true,
};

const RESERVED_GITHUB_PATHS = new Set([
  'about',
  'account',
  'apps',
  'collections',
  'contact',
  'customer-stories',
  'enterprise',
  'events',
  'explore',
  'features',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pricing',
  'pulls',
  'search',
  'security',
  'sessions',
  'settings',
  'signup',
  'site',
  'sponsors',
  'team',
  'topics',
  'trending',
]);

export interface ParsedGitHubTarget {
  type: 'profile' | 'repo';
  username: string;
  repo?: string;
  normalizedUrl: string;
}

/**
 * Parses a GitHub profile URL (https://github.com/user) or repo URL (https://github.com/user/repo).
 */
export function parseGitHubUrl(raw: string): ParsedGitHubTarget | null {
  const trimmed = (raw ?? '').trim().replace(/^[@\s]+/, '');
  if (!trimmed) return null;

  const withProtocol = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^(?:www\.)?github\.com\//i.test(trimmed)
    ? `https://${trimmed}`
    : null;

  if (!withProtocol) return null;

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    return null;
  }

  const segments = parsed.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) return null;
  const username = segments[0];
  if (
    !username ||
    RESERVED_GITHUB_PATHS.has(username.toLowerCase()) ||
    !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(username)
  ) {
    return null;
  }

  // Specific repository URL: github.com/owner/repo
  if (segments.length >= 2) {
    const rawRepo = segments[1].replace(/\.git$/i, '');
    const ignoredTab = /^(repositories|stars|projects|packages|followers|following|gists)$/i;
    if (rawRepo && !ignoredTab.test(rawRepo) && /^[a-zA-Z0-9._-]+$/.test(rawRepo)) {
      return {
        type: 'repo',
        username,
        repo: rawRepo,
        normalizedUrl: `https://github.com/${username}/${rawRepo}`,
      };
    }
  }

  return {
    type: 'profile',
    username,
    normalizedUrl: `https://github.com/${username}`,
  };
}

/**
 * Finds the first valid GitHub profile or repository URL inside arbitrary text (bios, resumes, notes).
 */
export function extractGitHubUrlFromText(text: string): string {
  if (!text) return '';
  const regex = /(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9-]+(?:\/[a-zA-Z0-9._-]+)?/gi;
  const matches = text.match(regex) ?? [];
  for (const m of matches) {
    const parsed = parseGitHubUrl(m.replace(/[),.;:!?]+$/, ''));
    if (parsed) return parsed.normalizedUrl;
  }
  return '';
}

function decodeBase64Utf8(b64: string): string {
  const cleaned = b64.replace(/\s+/g, '');
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

export function cleanReadmeExcerpt(markdown: string, maxChars = 900): string {
  if (!markdown) return '';
  const stripped = markdown
    // Remove HTML tags (badges, img tags, div alignments)
    .replace(/<[^>]+>/g, ' ')
    // Remove markdown badge images [![alt](img)](link) and ![alt](img)
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    // Convert markdown links [text](url) -> text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Remove fenced code blocks (too verbose for short summary)
    .replace(/```[\s\S]*?```/g, '[code block]')
    // Collapse excess headings/whitespace
    .replace(/^#+\s*/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (stripped.length <= maxChars) return stripped;
  return `${stripped.slice(0, maxChars).trim()}...`;
}

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token?.trim()) {
    headers['Authorization'] = `Bearer ${token.trim()}`;
  }
  return headers;
}

function parseRateLimit(res: Response): GitHubRateLimitInfo | undefined {
  const rawRem = res.headers.get('x-ratelimit-remaining');
  const rawLim = res.headers.get('x-ratelimit-limit');
  if (rawRem === null || rawLim === null) return undefined;
  const remaining = Number(rawRem);
  const limit = Number(rawLim);
  const rawReset = res.headers.get('x-ratelimit-reset');
  const resetSec = rawReset !== null ? Number(rawReset) : NaN;
  if (Number.isFinite(remaining) && Number.isFinite(limit) && limit > 0) {
    return {
      remaining,
      limit,
      resetAt: Number.isFinite(resetSec) ? resetSec * 1000 : 0,
    };
  }
  return undefined;
}

async function fetchReadmeExcerpt(
  owner: string,
  repo: string,
  headers: Record<string, string>,
): Promise<{ excerpt?: string; rateLimit?: GitHubRateLimitInfo }> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`,
      { headers },
    );
    const rateLimit = parseRateLimit(res);
    if (!res.ok) return { rateLimit };
    const json = (await res.json()) as { content?: string; encoding?: string };
    if (json.content && json.encoding === 'base64') {
      const decoded = decodeBase64Utf8(json.content);
      return { excerpt: cleanReadmeExcerpt(decoded, 900), rateLimit };
    }
    return { rateLimit };
  } catch {
    return {};
  }
}

interface RawGitHubRepo {
  name?: string;
  full_name?: string;
  html_url?: string;
  description?: string | null;
  language?: string | null;
  topics?: string[];
  stargazers_count?: number;
  pushed_at?: string;
  updated_at?: string;
  fork?: boolean;
}

function mapRepo(raw: RawGitHubRepo): GitHubRepoSummary {
  return {
    name: raw.name ?? '',
    fullName: raw.full_name ?? raw.name ?? '',
    url: raw.html_url ?? '',
    description: (raw.description ?? '').trim(),
    language: (raw.language ?? '').trim(),
    topics: Array.isArray(raw.topics) ? raw.topics.slice(0, 6) : [],
    stars: Number(raw.stargazers_count ?? 0),
    updatedAt: raw.pushed_at || raw.updated_at || '',
    isFork: Boolean(raw.fork),
    selected: true,
  };
}

export async function inspectGitHubTarget(
  rawUrl: string,
  options: Partial<GitHubInspectOptions> = {},
  token?: string,
): Promise<{ data: GitHubEnrichment; rateLimit?: GitHubRateLimitInfo }> {
  const target = parseGitHubUrl(rawUrl);
  if (!target) {
    throw new Error(`Invalid GitHub URL: "${rawUrl}". Use github.com/username or github.com/user/repo.`);
  }

  const opts: GitHubInspectOptions = { ...DEFAULT_GITHUB_OPTIONS, ...options };
  const headers = buildHeaders(token);
  let latestRateLimit: GitHubRateLimitInfo | undefined;

  const checkStatus = async (res: Response, context: string) => {
    const rl = parseRateLimit(res);
    if (rl) latestRateLimit = rl;
    if (res.status === 404) {
      throw new Error(`GitHub ${context} not found (404). Check the URL or repository visibility.`);
    }
    if (res.status === 403 || res.status === 429) {
      const resetHint =
        rl && rl.resetAt
          ? ` Resets at ${new Date(rl.resetAt).toLocaleTimeString()}.`
          : '';
      throw new Error(
        `GitHub API rate limit reached (${res.status}).${resetHint} Add a free GitHub Personal Access Token in Settings for 5,000 req/hr.`,
      );
    }
    if (!res.ok) {
      throw new Error(`GitHub API error (${res.status}) while inspecting ${context}.`);
    }
  };

  // Fetch user profile first (works for both profile URLs and repo URLs)
  const userRes = await fetch(
    `https://api.github.com/users/${encodeURIComponent(target.username)}`,
    { headers },
  );
  await checkStatus(userRes, `user "${target.username}"`);
  const userJson = (await userRes.json()) as {
    login?: string;
    html_url?: string;
    name?: string | null;
    bio?: string | null;
    company?: string | null;
    location?: string | null;
    public_repos?: number;
    followers?: number;
  };

  let repos: GitHubRepoSummary[] = [];

  if (target.type === 'repo' && target.repo) {
    const repoRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(target.username)}/${encodeURIComponent(target.repo)}`,
      { headers },
    );
    await checkStatus(repoRes, `repository "${target.username}/${target.repo}"`);
    const repoJson = (await repoRes.json()) as RawGitHubRepo;
    const summary = mapRepo(repoJson);
    if (opts.includeReadme) {
      const rm = await fetchReadmeExcerpt(target.username, target.repo, headers);
      if (rm.rateLimit) latestRateLimit = rm.rateLimit;
      summary.readmeExcerpt = rm.excerpt;
    }
    repos = [summary];
  } else {
    const reposRes = await fetch(
      `https://api.github.com/users/${encodeURIComponent(target.username)}/repos?sort=pushed&per_page=15&type=owner`,
      { headers },
    );
    await checkStatus(reposRes, `repositories for "${target.username}"`);
    const rawList = (await reposRes.json()) as RawGitHubRepo[];
    const filtered = Array.isArray(rawList)
      ? rawList.filter((r) => (opts.skipForks ? !r.fork : true))
      : [];

    // Rank by stars + recency, preferring repos with descriptions
    const ranked = [...filtered].sort((a, b) => {
      const scoreA =
        (a.stargazers_count ?? 0) * 3 + (a.description ? 5 : 0) + (a.language ? 2 : 0);
      const scoreB =
        (b.stargazers_count ?? 0) * 3 + (b.description ? 5 : 0) + (b.language ? 2 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
      return String(b.pushed_at ?? '').localeCompare(String(a.pushed_at ?? ''));
    });

    const maxRepos = Math.max(1, Math.min(10, opts.maxRepos || 5));
    repos = ranked.slice(0, maxRepos).map(mapRepo);

    // Fetch README excerpts for top 2 repos when enabled
    if (opts.includeReadme && repos.length > 0) {
      const readmeTargets = repos.slice(0, 2);
      for (const r of readmeTargets) {
        if (latestRateLimit && latestRateLimit.remaining <= 2) break;
        const rm = await fetchReadmeExcerpt(target.username, r.name, headers);
        if (rm.rateLimit) latestRateLimit = rm.rateLimit;
        if (rm.excerpt) r.readmeExcerpt = rm.excerpt;
      }
    }
  }

  const data: GitHubEnrichment = {
    username: userJson.login || target.username,
    profileUrl: target.normalizedUrl,
    targetType: target.type,
    name: (userJson.name ?? '').trim(),
    bio: (userJson.bio ?? '').trim(),
    company: (userJson.company ?? '').trim(),
    location: (userJson.location ?? '').trim(),
    publicRepos: Number(userJson.public_repos ?? repos.length),
    followers: Number(userJson.followers ?? 0),
    repos,
    fetchedAt: Date.now(),
  };

  return { data, rateLimit: latestRateLimit };
}
