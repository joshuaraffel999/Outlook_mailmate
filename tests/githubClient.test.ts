import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  cleanReadmeExcerpt,
  extractGitHubUrlFromText,
  inspectGitHubTarget,
  parseGitHubUrl,
} from '../src/background/githubClient';
import { buildTailorPrompts, promptRequestsGitHubScan } from '../src/background/xpikiClient';
import { analyzeQuickPaste } from '../src/shared/parsers';

describe('githubClient and GitHub tailoring integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses profile URLs, repo URLs, and rejects reserved paths', () => {
    expect(parseGitHubUrl('https://github.com/adamk')).toEqual({
      type: 'profile',
      username: 'adamk',
      normalizedUrl: 'https://github.com/adamk',
    });

    expect(parseGitHubUrl('github.com/adamk/pcb-router.git')).toEqual({
      type: 'repo',
      username: 'adamk',
      repo: 'pcb-router',
      normalizedUrl: 'https://github.com/adamk/pcb-router',
    });

    expect(parseGitHubUrl('https://github.com/adamk?tab=repositories')).toEqual({
      type: 'profile',
      username: 'adamk',
      normalizedUrl: 'https://github.com/adamk',
    });

    expect(parseGitHubUrl('https://github.com/settings')).toBeNull();
    expect(parseGitHubUrl('https://example.com/user')).toBeNull();
  });

  it('extracts embedded GitHub URLs from resumes and cleans README markdown', () => {
    const bio = 'Firmware engineer. Check out my work at https://github.com/erica-dev/stm32-rtos.';
    expect(extractGitHubUrlFromText(bio)).toBe('https://github.com/erica-dev/stm32-rtos');

    const md = '# STM32 RTOS\n[![Build](https://img.shields.io/badge.svg)](https://ci)\nReal-time **bare-metal** scheduler for ARM Cortex-M.';
    const cleaned = cleanReadmeExcerpt(md);
    expect(cleaned).not.toContain('img.shields.io');
    expect(cleaned).toContain('STM32 RTOS');
    expect(cleaned).toContain('ARM Cortex-M');
  });

  it('inspects a GitHub profile, filters forks, decodes README, and reads rate limits', async () => {
    const readmeB64 = btoa('# PCB Router\nAutomated KiCad PCB routing written in Python.');

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      // 1. /users/adamk
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            login: 'adamk',
            name: 'Adam Komosinski',
            bio: 'EE @ NYU Tandon',
            location: 'New York, NY',
            public_repos: 12,
            followers: 34,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'x-ratelimit-remaining': '58',
              'x-ratelimit-limit': '60',
            },
          },
        ),
      )
      // 2. /users/adamk/repos
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              name: 'forked-lib',
              full_name: 'adamk/forked-lib',
              html_url: 'https://github.com/adamk/forked-lib',
              description: 'Just a fork',
              language: 'C',
              stargazers_count: 100,
              fork: true,
              pushed_at: '2026-12-01T00:00:00Z',
            },
            {
              name: 'pcb-router-py',
              full_name: 'adamk/pcb-router-py',
              html_url: 'https://github.com/adamk/pcb-router-py',
              description: 'Automated PCB trace router',
              language: 'Python',
              topics: ['kicad', 'pcb'],
              stargazers_count: 42,
              fork: false,
              pushed_at: '2026-12-20T00:00:00Z',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      // 3. /repos/adamk/pcb-router-py/readme
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            encoding: 'base64',
            content: readmeB64,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'x-ratelimit-remaining': '56',
              'x-ratelimit-limit': '60',
            },
          },
        ),
      );

    const res = await inspectGitHubTarget(
      'https://github.com/adamk',
      { maxRepos: 5, includeReadme: true, skipForks: true },
      'ghp_testtoken',
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res.rateLimit?.remaining).toBe(56);
    expect(res.data.username).toBe('adamk');
    expect(res.data.repos).toHaveLength(1);
    expect(res.data.repos[0].name).toBe('pcb-router-py');
    expect(res.data.repos[0].readmeExcerpt).toContain('KiCad PCB routing');
  });

  it('auto-detects GitHub URL column in Quick Paste TSV', () => {
    const tsv = [
      'Adam Komosinski\tadam@gmail.com\tNew York, NY\thttps://github.com/adamk\tEE student at NYU',
      'Tarik Brown\ttarik@gmail.com\tBellevue, WA\tgithub.com/tarikb\tDevOps SWE at Blue Origin',
    ].join('\n');

    const analysis = analyzeQuickPaste(tsv);
    expect(analysis.format).toBe('tsv');
    expect(analysis.columns.some((c) => c.role === 'github')).toBe(true);
    expect(analysis.contacts[0].githubUrl).toBe('https://github.com/adamk');
    expect(analysis.contacts[1].githubUrl).toBe('https://github.com/tarikb');
  });

  it('triggers GitHub repo analysis only when Additional Prompt mentions GitHub/repos, while always passing raw GitHub URL', () => {
    expect(promptRequestsGitHubScan('Inspect their GitHub repositories and cite top projects.')).toBe(
      true,
    );
    expect(promptRequestsGitHubScan('Keep it short and friendly.')).toBe(false);
    expect(promptRequestsGitHubScan('', 'Check their README on GitHub')).toBe(true);

    const recipientWithGithub = {
      name: 'Adam',
      email: 'adam@gmail.com',
      bioText: 'EE student',
      githubUrl: 'https://github.com/adamk',
      githubData: {
        username: 'adamk',
        profileUrl: 'https://github.com/adamk',
        targetType: 'profile' as const,
        name: 'Adam',
        bio: 'Hardware & Python',
        company: '',
        location: 'NY',
        publicRepos: 5,
        followers: 10,
        fetchedAt: Date.now(),
        repos: [
          {
            name: 'pcb-router-py',
            fullName: 'adamk/pcb-router-py',
            url: 'https://github.com/adamk/pcb-router-py',
            description: 'Automated PCB router',
            language: 'Python',
            topics: ['pcb'],
            stars: 42,
            updatedAt: '',
            isFork: false,
            readmeExcerpt: 'KiCad 8 integration.',
            selected: true,
          },
          {
            name: 'dotfiles',
            fullName: 'adamk/dotfiles',
            url: 'https://github.com/adamk/dotfiles',
            description: 'Shell aliases',
            language: 'Shell',
            topics: [],
            stars: 0,
            updatedAt: '',
            isFork: false,
            selected: false,
          },
        ],
      },
    };

    // Without GitHub mention in prompt -> raw GitHub URL is passed, repo analysis is omitted
    const withoutScan = buildTailorPrompts({
      masterSubject: 'Quick connect',
      masterBody: 'Hi {{name}}, love your engineering work.',
      additionalPrompt: 'Keep it under 100 words.',
      recipient: recipientWithGithub,
    });
    expect(withoutScan.userPrompt).toContain('GitHub URL: https://github.com/adamk');
    expect(withoutScan.userPrompt).not.toContain('=== GITHUB REPOSITORY ANALYSIS ===');

    // With GitHub mention in prompt -> repo analysis IS injected (excluding unchecked repos)
    const withScan = buildTailorPrompts({
      masterSubject: 'Quick connect',
      masterBody: 'Hi {{name}}, love your engineering work.',
      additionalPrompt: 'Inspect their GitHub repositories and reference their best project.',
      recipient: recipientWithGithub,
    });
    expect(withScan.userPrompt).toContain('=== GITHUB REPOSITORY ANALYSIS ===');
    expect(withScan.userPrompt).toContain('pcb-router-py');
    expect(withScan.userPrompt).toContain('KiCad 8 integration.');
    expect(withScan.userPrompt).not.toContain('dotfiles');
  });
});
