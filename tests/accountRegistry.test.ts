import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, defaultSenderProfile } from '../src/shared/db';
import {
  isPlaceholderEmail,
  makeFallbackAccountEmail,
  normalizeZohoRegionHost,
} from '../src/shared/platform';

const mockTabsQuery = vi.fn();
const mockTabsGet = vi.fn();
const mockTabsSendMessage = vi.fn();

vi.mock('webextension-polyfill', () => ({
  default: {
    tabs: {
      query: (...args: unknown[]) => mockTabsQuery(...args),
      get: (...args: unknown[]) => mockTabsGet(...args),
      sendMessage: (...args: unknown[]) => mockTabsSendMessage(...args),
    },
    contextualIdentities: undefined,
  },
}));

vi.mock('../src/shared/platform', async () => {
  const actual = await vi.importActual<typeof import('../src/shared/platform')>(
    '../src/shared/platform',
  );
  return {
    ...actual,
    getBuildTarget: () => 'chrome',
    isChromeBuild: () => true,
    isAllowedProviderForBuild: (provider?: string) => provider === 'gmail' || provider === 'zoho',
  };
});

import {
  discoverOutlookAccounts,
  markAccountTabClosed,
  resolveAccountTabId,
} from '../src/background/accountRegistry';

describe('accountRegistry Chrome deduplication & Zoho Mail tab priority', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.accounts.clear();
    await db.campaigns.clear();
  });

  it('normalizes Zoho hosts and produces deterministic session fallback emails', () => {
    expect(normalizeZohoRegionHost('workplace.zoho.com')).toBe('zoho.com');
    expect(normalizeZohoRegionHost('mail.zoho.com')).toBe('zoho.com');
    expect(normalizeZohoRegionHost('workplace.zoho.eu')).toBe('zoho.eu');

    expect(makeFallbackAccountEmail('zoho', 'workplace.zoho.com', 'https://workplace.zoho.com')).toBe(
      'zoho-account@zoho.com',
    );
    expect(makeFallbackAccountEmail('zoho', 'mail.zoho.com', 'https://mail.zoho.com')).toBe(
      'zoho-account@zoho.com',
    );
    expect(
      makeFallbackAccountEmail('gmail', 'mail.google.com', 'https://mail.google.com/mail/u/0'),
    ).toBe('gmail-u0@mail.google.com');
    expect(
      makeFallbackAccountEmail('gmail', 'mail.google.com', 'https://mail.google.com/mail/u/1'),
    ).toBe('gmail-u1@mail.google.com');

    expect(isPlaceholderEmail('tab-2131853168@workplace.zoho.com')).toBe(true);
    expect(isPlaceholderEmail('zoho-account@zoho.com')).toBe(true);
    expect(isPlaceholderEmail('gmail-u0@mail.google.com')).toBe(true);
    expect(isPlaceholderEmail('ren@trainerbridge.org')).toBe(false);
  });

  it('collapses 3 open Zoho Workplace/Mail tabs and removes legacy tab-* zombies into 1 Zoho Mail account', async () => {
    // Seed the exact 3 zombie accounts from v1.3.1 screenshot
    const now = Date.now();
    for (const [id, origin] of [
      [2131853168, 'https://mail.zoho.com'],
      [2131853109, 'https://mail.zoho.com'],
      [2131853018, 'https://workplace.zoho.com'],
    ] as const) {
      const email = `tab-${id}@workplace.zoho.com`;
      await db.accounts.put({
        accountKey: `chrome-zoho::${email}`,
        provider: 'zoho',
        email,
        displayName: '',
        cookieStoreId: 'chrome-zoho',
        containerName: 'Zoho Mail',
        containerColor: 'orange',
        origin,
        lastTabId: id,
        status: 'online',
        senderProfile: { ...defaultSenderProfile(email), phone: '555-0199' },
        dailySentCount: 0,
        dailyCountDate: '2026-12-28',
        updatedAt: now,
      });
    }

    // Also seed a draft campaign pointing to one of the old tab-<id> keys
    await db.campaigns.put({
      id: 'camp-1',
      accountKey: 'chrome-zoho::tab-2131853168@workplace.zoho.com',
      accountKeys: ['chrome-zoho::tab-2131853168@workplace.zoho.com'],
      name: 'Zoho Campaign',
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      deliveryMode: 'individual',
      bulkConfig: { field: 'bcc', batchSize: 10 },
      composeMode: 'normal',
      normalTemplate: { subject: 'Hi', body: 'Hello' },
      tailorConfig: {
        masterSubject: '',
        masterBody: '',
        instructions: '',
        executionMode: 'review_first',
      },
      scheduleConfig: {
        preset: 'balanced',
        mainIntervalSec: 120,
        randomEnabled: true,
        jitterPercent: 25,
        dryRunMode: 'off',
      },
      stats: { total: 0, pending: 0, sent: 0, failed: 0, skipped: 0 },
    });

    // Chrome tabs.query returns 3 Zoho Workplace tabs (Dashboard first, then two Mail tabs)
    mockTabsQuery.mockResolvedValue([
      {
        id: 2131853018,
        url: 'https://workplace.zoho.com/#dashboard',
        status: 'complete',
        active: true,
        discarded: false,
      },
      {
        id: 2131853109,
        url: 'https://workplace.zoho.com/#mail',
        status: 'complete',
        active: false,
        discarded: false,
      },
      {
        id: 2131853168,
        url: 'https://workplace.zoho.com/#mail',
        status: 'complete',
        active: false,
        discarded: false,
      },
    ]);

    mockTabsSendMessage.mockImplementation(async (tabId: number) => {
      if (tabId === 2131853018) {
        return { loggedIn: true, email: undefined, origin: 'https://workplace.zoho.com', provider: 'zoho' };
      }
      return { loggedIn: true, email: undefined, origin: 'https://mail.zoho.com', provider: 'zoho' };
    });

    const accounts = await discoverOutlookAccounts();

    // Must collapse to EXACTLY 1 Zoho account!
    expect(accounts).toHaveLength(1);
    expect(accounts[0].accountKey).toBe('chrome-zoho::zoho-account@zoho.com');
    expect(accounts[0].email).toBe('zoho-account@zoho.com');
    // Must prefer the mail.zoho.com tab over the workplace.zoho.com Dashboard tab!
    expect(accounts[0].origin).toBe('https://mail.zoho.com');
    expect([2131853109, 2131853168]).toContain(accounts[0].lastTabId);
    // Must preserve user's senderProfile phone when migrating off legacy placeholder
    expect(accounts[0].senderProfile.phone).toBe('555-0199');

    // Saved campaign must also migrate cleanly to the unified accountKey
    const migrated = await db.campaigns.get('camp-1');
    expect(migrated?.accountKey).toBe('chrome-zoho::zoho-account@zoho.com');
    expect(migrated?.accountKeys).toEqual(['chrome-zoho::zoho-account@zoho.com']);
  });

  it('merges Dashboard tab without email into real Zoho email tab and keeps two Gmail /u/N slots distinct', async () => {
    mockTabsQuery.mockResolvedValue([
      {
        id: 101,
        url: 'https://workplace.zoho.com/#dashboard',
        status: 'complete',
        active: true,
        discarded: false,
      },
      {
        id: 102,
        url: 'https://mail.zoho.com/zm/#mail/folder/inbox',
        status: 'complete',
        active: false,
        discarded: false,
      },
      {
        id: 201,
        url: 'https://mail.google.com/mail/u/0/#inbox',
        status: 'complete',
        active: false,
        discarded: false,
      },
      {
        id: 202,
        url: 'https://mail.google.com/mail/u/0/#sent',
        status: 'complete',
        active: false,
        discarded: false,
      },
      {
        id: 203,
        url: 'https://mail.google.com/mail/u/1/#inbox',
        status: 'complete',
        active: false,
        discarded: false,
      },
    ]);

    mockTabsSendMessage.mockImplementation(async (tabId: number) => {
      if (tabId === 101) {
        return { loggedIn: true, email: undefined, origin: 'https://workplace.zoho.com', provider: 'zoho' };
      }
      if (tabId === 102) {
        return {
          loggedIn: true,
          email: 'ren@trainerbridge.org',
          origin: 'https://mail.zoho.com',
          provider: 'zoho',
        };
      }
      if (tabId === 201 || tabId === 202) {
        return {
          loggedIn: true,
          email: 'alice@gmail.com',
          origin: 'https://mail.google.com/mail/u/0',
          provider: 'gmail',
        };
      }
      return {
        loggedIn: true,
        email: undefined,
        origin: 'https://mail.google.com/mail/u/1',
        provider: 'gmail',
      };
    });

    const accounts = await discoverOutlookAccounts();
    const emails = accounts.map((a) => a.email).sort();
    expect(emails).toEqual([
      'alice@gmail.com',
      'gmail-u1@mail.google.com',
      'ren@trainerbridge.org',
    ]);

    const zoho = accounts.find((a) => a.provider === 'zoho');
    expect(zoho?.lastTabId).toBe(102);

    // Also verify resolveAccountTabId prefers mail.zoho.com tab even if lastTabId points to Dashboard
    await db.accounts.update(zoho!.accountKey, { lastTabId: 101 });
    mockTabsGet.mockResolvedValue({
      id: 101,
      url: 'https://workplace.zoho.com/#dashboard',
      status: 'complete',
      discarded: false,
    });
    const resolvedTab = await resolveAccountTabId(zoho!.accountKey);
    expect(resolvedTab).toBe(102);
  });

  it('returns ONLY currently open accounts (hiding previously closed tabs like tab_closed Zoho accounts)', async () => {
    const now = Date.now();
    // Seed a previously-seen real Zoho account whose tab is no longer open
    await db.accounts.put({
      accountKey: 'chrome-zoho::dan.wang@trainerbridge.org',
      provider: 'zoho',
      email: 'dan.wang@trainerbridge.org',
      displayName: 'Dan Wang',
      cookieStoreId: 'chrome-zoho',
      containerName: 'Zoho Mail',
      containerColor: 'orange',
      origin: 'https://mail.zoho.com',
      lastTabId: 999,
      status: 'online',
      senderProfile: defaultSenderProfile('dan.wang@trainerbridge.org', 'Dan Wang'),
      dailySentCount: 0,
      dailyCountDate: '2026-12-28',
      updatedAt: now - 1000,
    });

    // Only ONE Zoho tab is currently open (without exposing email)
    mockTabsQuery.mockResolvedValue([
      {
        id: 505,
        url: 'https://workplace.zoho.com/#mail',
        status: 'complete',
        active: true,
        discarded: false,
      },
    ]);
    mockTabsSendMessage.mockResolvedValue({
      loggedIn: true,
      email: undefined,
      origin: 'https://mail.zoho.com',
      provider: 'zoho',
    });

    const accounts = await discoverOutlookAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].email).toBe('zoho-account@zoho.com');
    expect(accounts[0].status).toBe('online');

    // Old real account is kept in DB as tab_closed (preserving sender profile) but NOT returned
    const closedAcc = await db.accounts.get('chrome-zoho::dan.wang@trainerbridge.org');
    expect(closedAcc?.status).toBe('tab_closed');

    // Closing the active tab removes the placeholder immediately
    await markAccountTabClosed(505);
    expect(await db.accounts.get('chrome-zoho::zoho-account@zoho.com')).toBeUndefined();
  });
});
