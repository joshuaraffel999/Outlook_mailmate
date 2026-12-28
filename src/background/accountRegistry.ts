import browser from 'webextension-polyfill';
import type { ContentAccountInfo, MailProvider, OutlookAccount } from '../shared/types';
import { db, defaultSenderProfile, getLocalDateString, makeAccountKey } from '../shared/db';
import { isAllowedProviderForBuild, isChromeBuild, isPlaceholderEmail } from '../shared/platform';

export const OUTLOOK_URL_PATTERNS = [
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://outlook.cloud.microsoft/*',
];

export const CHROME_MAIL_URL_PATTERNS = [
  'https://mail.google.com/*',
  'https://mail.zoho.com/*',
  'https://mail.zoho.eu/*',
  'https://mail.zoho.in/*',
  'https://mail.zoho.com.au/*',
  'https://mail.zoho.jp/*',
  'https://mail.zoho.ca/*',
  'https://mail.zohocloud.ca/*',
  'https://workplace.zoho.com/*',
  'https://workplace.zoho.eu/*',
  'https://workplace.zoho.in/*',
];

export function getActiveMailUrlPatterns(): string[] {
  return isChromeBuild() ? CHROME_MAIL_URL_PATTERNS : OUTLOOK_URL_PATTERNS;
}

export function supportsFirefoxContainers(): boolean {
  return Boolean(!isChromeBuild() && browser.contextualIdentities?.query);
}

function inferProviderFromUrl(urlStr?: string): MailProvider | null {
  if (!urlStr) return null;
  const lower = urlStr.toLowerCase();
  if (isChromeBuild()) {
    if (lower.includes('mail.google.com')) return 'gmail';
    if (lower.includes('zoho.')) return 'zoho';
    return null;
  }
  if (
    lower.includes('outlook.live.com') ||
    lower.includes('outlook.office.com') ||
    lower.includes('outlook.office365.com') ||
    lower.includes('outlook.cloud.microsoft')
  ) {
    return 'outlook';
  }
  return null;
}

function providerDisplayBadge(provider: MailProvider): { name: string; color: string } {
  if (provider === 'gmail') return { name: 'Gmail', color: 'red' };
  if (provider === 'zoho') return { name: 'Zoho Mail', color: 'orange' };
  return { name: 'Default', color: 'toolbar' };
}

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
  map.set('chrome-default', { name: 'Chrome', color: 'blue' });
  try {
    if (supportsFirefoxContainers()) {
      const identities = await browser.contextualIdentities.query({});
      for (const id of identities) {
        map.set(id.cookieStoreId, { name: id.name, color: id.color });
      }
    }
  } catch {
    // Containers unavailable
  }
  return map;
}

const EMAIL_FROM_TITLE_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

async function ensureContentScriptInjected(tabId: number): Promise<boolean> {
  try {
    const chromeApi = (
      globalThis as {
        chrome?: {
          scripting?: {
            executeScript: (opts: {
              target: { tabId: number; allFrames?: boolean };
              files: string[];
            }) => Promise<unknown>;
          };
        };
      }
    ).chrome;

    if (chromeApi?.scripting?.executeScript) {
      await chromeApi.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['content.js'],
      });
      await new Promise((r) => setTimeout(r, 200));
      return true;
    }
    if (browser.scripting?.executeScript) {
      await browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['content.js'],
      });
      await new Promise((r) => setTimeout(r, 200));
      return true;
    }
  } catch {
    // Tab may be discarded, restricted, or still loading
  }
  return false;
}

export async function queryTabAccountInfo(tabId: number): Promise<ContentAccountInfo | null> {
  try {
    const info = (await browser.tabs.sendMessage(tabId, {
      type: 'DETECT_ACCOUNT',
    })) as ContentAccountInfo | undefined;
    if (info) return info;
  } catch {
    // Chrome does NOT auto-inject content scripts into tabs that were already open before loading/reloading the extension!
    // Programmatically inject content.js on-demand and retry once.
    const injected = await ensureContentScriptInjected(tabId);
    if (injected) {
      try {
        const retryInfo = (await browser.tabs.sendMessage(tabId, {
          type: 'DETECT_ACCOUNT',
        })) as ContentAccountInfo | undefined;
        if (retryInfo) return retryInfo;
      } catch {
        // Fallback below
      }
    }
  }
  return null;
}

/**
 * Discovers all open supported mail tabs:
 * - Firefox build: Outlook Web across all Firefox Multi-Account Containers
 * - Chrome build: Gmail (including /mail/u/0, /u/1, /u/2...) and Zoho Mail tabs
 */
export async function discoverOutlookAccounts(): Promise<OutlookAccount[]> {
  const [tabs, containerMap, existingAccounts] = await Promise.all([
    browser.tabs.query({ url: getActiveMailUrlPatterns() }),
    getContainerMap(),
    db.accounts.toArray(),
  ]);

  const seenOnlineKeys = new Set<string>();
  const seenTabIds = new Set<number>();
  const resolvedCookieStoresWithEmail = new Set<string>();
  const today = getLocalDateString();
  const useContainers = supportsFirefoxContainers();

  for (const tab of tabs) {
    if (tab.id === undefined || seenTabIds.has(tab.id)) continue;
    const provider = inferProviderFromUrl(tab.url);
    if (!provider || !isAllowedProviderForBuild(provider)) continue;
    seenTabIds.add(tab.id);

    const cookieStoreId = useContainers
      ? tab.cookieStoreId || 'firefox-default'
      : `chrome-${provider}`;

    let info = await queryTabAccountInfo(tab.id);
    const resolvedProvider: MailProvider =
      info?.provider && isAllowedProviderForBuild(info.provider) ? info.provider : provider;
    if (!isAllowedProviderForBuild(resolvedProvider)) continue;

    let origin =
      resolvedProvider === 'gmail'
        ? 'https://mail.google.com/mail/u/0'
        : resolvedProvider === 'zoho'
        ? 'https://mail.zoho.com'
        : 'https://outlook.live.com';
    let host = 'mail.google.com';
    try {
      if (tab.url) {
        const parsed = new URL(tab.url);
        host = parsed.hostname;
        if (resolvedProvider === 'gmail') {
          const slotMatch = parsed.pathname.match(/^(\/mail\/u\/\d+)/);
          origin = `${parsed.origin}${slotMatch ? slotMatch[1] : '/mail/u/0'}`;
        } else {
          origin = parsed.origin;
        }
      }
    } catch {
      // ignore
    }

    // Fallback for Chrome Memory-Saver discarded tabs or still-hydrating mail tabs:
    // if the tab URL is clearly an open Gmail/Zoho mailbox, extract email from tab.title!
    if (!info && tab.url && !/accounts\.(google|zoho)\./i.test(tab.url)) {
      const titleEmail = (tab.title ?? '').match(EMAIL_FROM_TITLE_RE)?.[0]?.toLowerCase();
      if (resolvedProvider === 'gmail' || resolvedProvider === 'zoho') {
        info = {
          loggedIn: true,
          email: titleEmail,
          origin,
          provider: resolvedProvider,
        };
      }
    }

    if (!info || !info.loggedIn) {
      continue;
    }

    const badge = useContainers
      ? containerMap.get(cookieStoreId) ?? {
          name: cookieStoreId === 'firefox-default' ? 'Default' : cookieStoreId,
          color: 'toolbar',
        }
      : providerDisplayBadge(resolvedProvider);

    const realEmail =
      info.email && !isPlaceholderEmail(info.email) ? info.email.trim().toLowerCase() : undefined;
    const email = realEmail || `tab-${tab.id}@${host}`;
    const accountKey = makeAccountKey(cookieStoreId, email);
    seenOnlineKeys.add(accountKey);

    if (realEmail) {
      resolvedCookieStoresWithEmail.add(cookieStoreId);
      // Remove any stale placeholder tied to this tab ID or host
      const stalePlaceholderKey = makeAccountKey(cookieStoreId, `tab-${tab.id}@${host}`);
      if (stalePlaceholderKey !== accountKey) {
        await db.accounts.delete(stalePlaceholderKey);
      }
      for (const acc of existingAccounts) {
        if (
          isPlaceholderEmail(acc.email) &&
          (acc.lastTabId === tab.id || acc.cookieStoreId === cookieStoreId) &&
          acc.accountKey !== accountKey
        ) {
          await db.accounts.delete(acc.accountKey);
        }
      }
    }

    const prev = await db.accounts.get(accountKey);
    const updated: OutlookAccount = {
      accountKey,
      provider: resolvedProvider,
      email,
      displayName: info.displayName || prev?.displayName || '',
      cookieStoreId,
      containerName: badge.name,
      containerColor: badge.color,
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

  for (const acc of existingAccounts) {
    // Delete accounts belonging to the other browser build's providers
    if (!isAllowedProviderForBuild(acc.provider)) {
      await db.accounts.delete(acc.accountKey);
      continue;
    }
    // Never keep stale synthetic tab-<id>@host placeholders around as tab_closed zombies
    if (isPlaceholderEmail(acc.email)) {
      if (
        !seenOnlineKeys.has(acc.accountKey) ||
        resolvedCookieStoresWithEmail.has(acc.cookieStoreId)
      ) {
        await db.accounts.delete(acc.accountKey);
      }
      continue;
    }
    if (!seenOnlineKeys.has(acc.accountKey) && acc.status === 'online') {
      await db.accounts.update(acc.accountKey, {
        status: 'tab_closed',
        lastTabId: undefined,
        updatedAt: Date.now(),
      });
    }
  }

  const all = await db.accounts.orderBy('updatedAt').reverse().toArray();
  return all.filter((acc) => isAllowedProviderForBuild(acc.provider));
}

/**
 * Firefox: Creates a new isolated Multi-Account Container with Outlook Mail.
 * Chrome: Opens a fresh Gmail (/mail/u/N) or Zoho Mail tab so users can sign in to another account.
 */
export async function createOutlookContainerAccount(
  requestedName?: string,
  origin?: string,
): Promise<{ ok: boolean; containerName?: string; tabId?: number; error?: string }> {
  if (isChromeBuild()) {
    const targetUrl =
      origin === 'zoho'
        ? 'https://mail.zoho.com/'
        : 'https://accounts.google.com/AccountChooser?continue=https://mail.google.com/mail/';
    try {
      const tab = await browser.tabs.create({ url: targetUrl, active: true });
      return {
        ok: true,
        containerName: origin === 'zoho' ? 'Zoho Mail' : 'Gmail',
        tabId: tab.id,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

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

    const mailUrl = `${(origin || 'https://outlook.live.com').replace(/\/+$/, '')}/mail/`;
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
 * Resolves a live, verified tabId for a specific accountKey across Firefox containers or Chrome tabs.
 */
export async function resolveAccountTabId(accountKey: string): Promise<number | null> {
  const account = await db.accounts.get(accountKey);
  if (!account || !isAllowedProviderForBuild(account.provider)) return null;

  const useContainers = supportsFirefoxContainers();
  const isPlaceholder = isPlaceholderEmail(account.email);

  if (account.lastTabId !== undefined) {
    try {
      const tab = await browser.tabs.get(account.lastTabId);
      const containerMatches =
        !useContainers || (tab.cookieStoreId || 'firefox-default') === account.cookieStoreId;
      if (tab && containerMatches) {
        const info = await queryTabAccountInfo(account.lastTabId);
        if (
          info?.loggedIn &&
          (isPlaceholder ||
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

  const queryInfo: browser.Tabs.QueryQueryInfoType = {
    url: getActiveMailUrlPatterns(),
  };
  if (useContainers && account.cookieStoreId) {
    queryInfo.cookieStoreId = account.cookieStoreId;
  }

  const tabs = await browser.tabs.query(queryInfo);
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const info = await queryTabAccountInfo(tab.id);
    if (
      info?.loggedIn &&
      (isPlaceholder ||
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
 * Reopens an account's mail tab in the background (never stealing focus).
 * On Firefox, preserves the exact cookieStoreId container; on Chrome, preserves Gmail /u/N or Zoho origin.
 */
export async function reopenAccountTabInBackground(
  accountKey: string,
  dedicatedWindow = false,
): Promise<{ ok: boolean; tabId?: number; error?: string }> {
  const account = await db.accounts.get(accountKey);
  if (!account) {
    return { ok: false, error: 'Account not found.' };
  }

  const mailUrl =
    account.provider === 'gmail'
      ? `${account.origin.replace(/\/+$/, '')}/#inbox`
      : account.provider === 'zoho'
      ? `${account.origin.replace(/\/+$/, '')}/zm/`
      : `${account.origin.replace(/\/+$/, '')}/mail/`;

  const useCookieStore =
    supportsFirefoxContainers() &&
    account.cookieStoreId &&
    account.cookieStoreId !== 'firefox-default' &&
    !account.cookieStoreId.startsWith('chrome-');

  try {
    if (dedicatedWindow) {
      const createOpts: Record<string, unknown> = {
        url: mailUrl,
        focused: false,
      };
      if (useCookieStore) createOpts.cookieStoreId = account.cookieStoreId;
      const win = await browser.windows.create(
        createOpts as browser.Windows.CreateCreateDataType,
      );
      const tabId = win.tabs?.[0]?.id;
      if (tabId !== undefined) {
        await db.accounts.update(accountKey, { lastTabId: tabId, updatedAt: Date.now() });
      }
      return { ok: true, tabId };
    }

    const tabOpts: Record<string, unknown> = {
      url: mailUrl,
      active: false,
    };
    if (useCookieStore) tabOpts.cookieStoreId = account.cookieStoreId;
    const tab = await browser.tabs.create(tabOpts as browser.Tabs.CreateCreatePropertiesType);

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
