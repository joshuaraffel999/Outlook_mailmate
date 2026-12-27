import browser from 'webextension-polyfill';
import type { ContentAccountInfo, OutlookAccount } from '../shared/types';
import { db, defaultSenderProfile, getLocalDateString, makeAccountKey } from '../shared/db';

export const OUTLOOK_URL_PATTERNS = [
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://outlook.cloud.microsoft/*',
];

const CONTAINER_COLORS = [
  'blue',
  'orange',
  'green',
  'purple',
  'turquoise',
  'pink',
  'yellow',
  'red',
] as const;

interface ContainerMeta {
  name: string;
  color: string;
}

async function getContainerMap(): Promise<Map<string, ContainerMeta>> {
  const map = new Map<string, ContainerMeta>();
  map.set('firefox-default', { name: 'Default', color: 'toolbar' });
  try {
    if (browser.contextualIdentities?.query) {
      const identities = await browser.contextualIdentities.query({});
      for (const id of identities) {
        map.set(id.cookieStoreId, { name: id.name, color: id.color });
      }
    }
  } catch {
    // Firefox Multi-Account Containers disabled or unavailable
  }
  return map;
}

export async function queryTabAccountInfo(tabId: number): Promise<ContentAccountInfo | null> {
  try {
    const info = (await browser.tabs.sendMessage(tabId, {
      type: 'DETECT_ACCOUNT',
    })) as ContentAccountInfo | undefined;
    return info ?? null;
  } catch {
    return null;
  }
}

/**
 * Discovers all open Outlook tabs across all Firefox windows and Multi-Account Containers,
 * updates IndexedDB account records, and returns the sorted list of accounts.
 * Properly disambiguates 3, 5, 10+ simultaneous tabs even before email labels hydrate.
 */
export async function discoverOutlookAccounts(): Promise<OutlookAccount[]> {
  const [tabs, containerMap, existingAccounts] = await Promise.all([
    browser.tabs.query({ url: OUTLOOK_URL_PATTERNS }),
    getContainerMap(),
    db.accounts.toArray(),
  ]);

  const seenOnlineKeys = new Set<string>();
  const today = getLocalDateString();

  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const cookieStoreId = tab.cookieStoreId || 'firefox-default';
    const container = containerMap.get(cookieStoreId) ?? {
      name: cookieStoreId === 'firefox-default' ? 'Default' : cookieStoreId,
      color: 'toolbar',
    };

    const info = await queryTabAccountInfo(tab.id);
    let origin = 'https://outlook.live.com';
    let host = 'outlook.live.com';
    try {
      if (tab.url) {
        const parsed = new URL(tab.url);
        origin = parsed.origin;
        host = parsed.hostname;
      }
    } catch {
      // ignore
    }

    if (!info || !info.loggedIn) {
      continue;
    }

    // Never collapse multiple unhydrated tabs onto one placeholder key — disambiguate by tabId
    const email = info.email || `tab-${tab.id}@${host}`;
    const accountKey = makeAccountKey(cookieStoreId, email);
    seenOnlineKeys.add(accountKey);

    // If real email is now known, remove any stale tab-placeholder record for this exact tabId
    if (info.email) {
      const stalePlaceholderKey = makeAccountKey(cookieStoreId, `tab-${tab.id}@${host}`);
      if (stalePlaceholderKey !== accountKey) {
        await db.accounts.delete(stalePlaceholderKey);
      }
    }

    const prev = await db.accounts.get(accountKey);
    const updated: OutlookAccount = {
      accountKey,
      email,
      displayName: info.displayName || prev?.displayName || '',
      cookieStoreId,
      containerName: container.name,
      containerColor: container.color,
      origin: info.origin || origin,
      lastTabId: tab.id,
      status: 'online',
      senderProfile: prev?.senderProfile ?? defaultSenderProfile(email, info.displayName || ''),
      dailySentCount: prev && prev.dailyCountDate === today ? prev.dailySentCount : 0,
      dailyCountDate: today,
      updatedAt: Date.now(),
    };

    await db.accounts.put(updated);
  }

  // Mark previously known accounts whose tabs are no longer open as tab_closed
  for (const acc of existingAccounts) {
    if (!seenOnlineKeys.has(acc.accountKey) && acc.status === 'online') {
      await db.accounts.update(acc.accountKey, {
        status: 'tab_closed',
        lastTabId: undefined,
        updatedAt: Date.now(),
      });
    }
  }

  return db.accounts.orderBy('updatedAt').reverse().toArray();
}

/**
 * Creates a brand-new isolated Firefox Multi-Account Container and opens Outlook Mail in it
 * so users can run 3, 5, 10+ separate Outlook accounts concurrently.
 */
export async function createOutlookContainerAccount(
  requestedName?: string,
  origin = 'https://outlook.live.com',
): Promise<{ ok: boolean; containerName?: string; tabId?: number; error?: string }> {
  if (!browser.contextualIdentities?.create) {
    return {
      ok: false,
      error:
        'Firefox Multi-Account Containers API is unavailable. Enable "privacy.userContext.enabled" in about:config.',
    };
  }

  try {
    const existing = await browser.contextualIdentities.query({});
    const nextNum = existing.filter((c) => /^outlook/i.test(c.name)).length + 1;
    const name = requestedName?.trim() || `Outlook #${nextNum}`;
    const color = CONTAINER_COLORS[existing.length % CONTAINER_COLORS.length];

    const identity = await browser.contextualIdentities.create({
      name,
      color,
      icon: 'briefcase',
    });

    const mailUrl = `${origin.replace(/\/+$/, '')}/mail/`;
    const tab = await browser.tabs.create({
      url: mailUrl,
      active: true,
      cookieStoreId: identity.cookieStoreId,
    });

    return { ok: true, containerName: identity.name, tabId: tab.id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Resolves a live, verified tabId for a specific Outlook accountKey.
 * Strictly matches both cookieStoreId and detected mailbox email.
 */
export async function resolveAccountTabId(accountKey: string): Promise<number | null> {
  const account = await db.accounts.get(accountKey);
  if (!account) return null;

  const isPlaceholderEmail = /^tab-\d+@/.test(account.email);

  // Fast check: try cached lastTabId first
  if (account.lastTabId !== undefined) {
    try {
      const tab = await browser.tabs.get(account.lastTabId);
      if (tab && (tab.cookieStoreId || 'firefox-default') === account.cookieStoreId) {
        const info = await queryTabAccountInfo(account.lastTabId);
        if (
          info?.loggedIn &&
          (isPlaceholderEmail ||
            !info.email ||
            info.email.toLowerCase() === account.email.toLowerCase())
        ) {
          return account.lastTabId;
        }
      }
    } catch {
      // Tab closed or inaccessible -> rescan below
    }
  }

  // Full scan of matching container tabs
  const tabs = await browser.tabs.query({
    url: OUTLOOK_URL_PATTERNS,
    cookieStoreId: account.cookieStoreId,
  });

  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const info = await queryTabAccountInfo(tab.id);
    if (
      info?.loggedIn &&
      (isPlaceholderEmail ||
        !info.email ||
        info.email.toLowerCase() === account.email.toLowerCase())
    ) {
      await db.accounts.update(accountKey, {
        lastTabId: tab.id,
        status: 'online',
        updatedAt: Date.now(),
      });
      return tab.id;
    }
  }

  await db.accounts.update(accountKey, {
    lastTabId: undefined,
    status: 'tab_closed',
    updatedAt: Date.now(),
  });
  return null;
}

/**
 * Reopens an Outlook account's tab in the background in its exact original Firefox Container,
 * never stealing focus from the user's current tab.
 */
export async function reopenAccountTabInBackground(
  accountKey: string,
  dedicatedWindow = false,
): Promise<{ ok: boolean; tabId?: number; error?: string }> {
  const account = await db.accounts.get(accountKey);
  if (!account) {
    return { ok: false, error: 'Account not found.' };
  }

  const mailUrl = `${account.origin.replace(/\/+$/, '')}/mail/`;

  try {
    if (dedicatedWindow) {
      const win = await browser.windows.create({
        url: mailUrl,
        focused: false,
        cookieStoreId:
          account.cookieStoreId !== 'firefox-default' ? account.cookieStoreId : undefined,
      } as browser.Windows.CreateCreateDataType);
      const tabId = win.tabs?.[0]?.id;
      if (tabId !== undefined) {
        await db.accounts.update(accountKey, { lastTabId: tabId, updatedAt: Date.now() });
      }
      return { ok: true, tabId };
    }

    const tab = await browser.tabs.create({
      url: mailUrl,
      active: false,
      cookieStoreId:
        account.cookieStoreId !== 'firefox-default' ? account.cookieStoreId : undefined,
    });

    if (tab.id !== undefined) {
      await db.accounts.update(accountKey, { lastTabId: tab.id, updatedAt: Date.now() });
    }
    return { ok: true, tabId: tab.id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
