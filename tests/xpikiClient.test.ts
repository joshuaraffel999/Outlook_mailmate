import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  buildTailorPrompts,
  normalizeBaseUrl,
  parseTailoredOutput,
  tailorEmailWithXpiki,
} from '../src/background/xpikiClient';
import type { AIConfig, Recipient } from '../src/shared/types';

describe('xpikiClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes XPIKI base URL cleanly', () => {
    expect(normalizeBaseUrl('https://api.xpiki.com/v1/')).toBe('https://api.xpiki.com/v1');
    expect(normalizeBaseUrl('')).toBe('https://api.xpiki.com/v1');
  });

  it('parses raw JSON, fenced JSON, and Subject/Body fallbacks', () => {
    expect(
      parseTailoredOutput('{"subject":"Hi Jane","body":"Great resume!"}', 'Fallback'),
    ).toEqual({ subject: 'Hi Jane', body: 'Great resume!' });

    expect(
      parseTailoredOutput(
        '```json\n{"subject":"Hello","body":"Line 1\\nLine 2"}\n```',
        'Fallback',
      ),
    ).toEqual({ subject: 'Hello', body: 'Line 1\nLine 2' });

    expect(
      parseTailoredOutput('Subject: Custom Subject\n\nBody paragraph here.', 'Fallback'),
    ).toEqual({ subject: 'Custom Subject', body: 'Body paragraph here.' });
  });

  it('falls back to template rendering when recipient has no bio', async () => {
    const aiConfig: AIConfig = {
      baseUrl: 'https://api.xpiki.com/v1',
      apiKey: '',
      defaultModel: 'gpt-4o-mini',
      temperature: 0.7,
      maxConcurrency: 3,
    };
    const recipient: Recipient = {
      id: 'r1',
      campaignId: 'c1',
      email: 'alex@test.com',
      name: 'Alex',
      bioText: '',
      customFields: {},
      tailorStatus: 'none',
      sendStatus: 'pending',
      attempts: 0,
      orderIndex: 0,
    };

    const res = await tailorEmailWithXpiki({
      aiConfig,
      masterSubject: 'Hello {{name}}',
      masterBody: 'Hi {{name}}, from {{my_name}}.',
      instructions: '',
      recipient,
      sender: {
        name: 'Sam',
        email: 'sam@outlook.com',
        phone: '',
        title: '',
        company: '',
        signature: '',
      },
    });

    expect(res.subject).toBe('Hello Alex');
    expect(res.body).toBe('Hi Alex, from Sam.');
  });

  it('calls https://api.xpiki.com/v1/chat/completions with Bearer auth', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  subject: 'Loved your Rust work, Jordan',
                  body: 'Hi Jordan,\n\nYour distributed systems experience caught my eye.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await tailorEmailWithXpiki({
      aiConfig: {
        baseUrl: 'https://api.xpiki.com/v1',
        apiKey: 'xpiki-test-key',
        defaultModel: 'gpt-4o-mini',
        temperature: 0.6,
        maxConcurrency: 3,
      },
      masterSubject: 'Quick connect',
      masterBody: 'Hi {{name}}, let us connect.',
      instructions: 'Be concise.',
      recipient: {
        id: 'r2',
        campaignId: 'c1',
        email: 'jordan@dev.io',
        name: 'Jordan',
        bioText: 'Staff Rust engineer building distributed systems.',
        customFields: {},
        tailorStatus: 'none',
        sendStatus: 'pending',
        attempts: 0,
        orderIndex: 0,
      },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.xpiki.com/v1/chat/completions');
    expect((init?.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer xpiki-test-key',
    );
    expect(res.subject).toBe('Loved your Rust work, Jordan');
    expect(res.body).toContain('distributed systems');
  });

  it('injects campaign additionalPrompt and recipient customPrompt into XPIKI messages and runs even without bio', async () => {
    const built = buildTailorPrompts({
      masterSubject: 'Quick intro',
      masterBody: 'Hi {{name}}, let us chat.',
      additionalPrompt: 'Keep under 90 words and write in a friendly casual tone.',
      recipientPrompt: 'Mention we met at PyCon.',
      recipient: {
        name: 'Taylor',
        email: 'taylor@example.com',
        bioText: '',
        customFields: {},
      },
    });

    expect(built.systemPrompt).toContain('ADDITIONAL PROMPT FROM USER');
    expect(built.userPrompt).toContain('Keep under 90 words and write in a friendly casual tone.');
    expect(built.userPrompt).toContain('Mention we met at PyCon.');

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  subject: 'Great meeting you at PyCon, Taylor',
                  body: 'Hey Taylor! Awesome meeting you at PyCon — would love to chat soon.',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await tailorEmailWithXpiki({
      aiConfig: {
        baseUrl: 'https://api.xpiki.com/v1',
        apiKey: 'xpiki-test-key',
        defaultModel: 'gpt-4o-mini',
        temperature: 0.7,
        maxConcurrency: 3,
      },
      masterSubject: 'Quick intro',
      masterBody: 'Hi {{name}}, let us chat.',
      instructions: '',
      additionalPrompt: 'Keep under 90 words and write in a friendly casual tone.',
      recipient: {
        id: 'r3',
        campaignId: 'c1',
        email: 'taylor@example.com',
        name: 'Taylor',
        bioText: '',
        customFields: {},
        customPrompt: 'Mention we met at PyCon.',
        tailorStatus: 'none',
        sendStatus: 'pending',
        attempts: 0,
        orderIndex: 0,
      },
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const bodySent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(bodySent.messages[1].content).toContain('Keep under 90 words');
    expect(bodySent.messages[1].content).toContain('Mention we met at PyCon.');
    expect(res.subject).toBe('Great meeting you at PyCon, Taylor');
  });
});
