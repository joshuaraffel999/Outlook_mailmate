import browser from 'webextension-polyfill';
import type { ContentAccountInfo, MailProvider, OutlookAccount } from '../shared/types';
import { db, defaultSenderProfile, getLocalDateString, makeAccountKey } from '../shared/db';
import {
  isAllowedProviderForBuild,
  isChromeBuild,
  isPlaceholderEmail,
  makeFallbackAccountEmail,
  normalizeZohoRegionHost,
} from '../shared/platform';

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

interface DiscoveredCandidate {
  tabId: number;
  provider: MailProvider;
  cookieStoreId: string;
  sessionGroupKey: string;
  host: string;
  origin: string;
  realEmail?: string;
  displayName?: string;
  badge: ContainerMeta;
  score: number;
}

function buildSessionGroupKey(
  provider: MailProvider,
  cookieStoreId: string,
  host: string,
  origin: string,
): string {
  if (provider === 'zoho') {
    return `${cookieStoreId}::zoho::${normalizeZohoRegionHost(host)}`;
  }
  if (provider === 'gmail') {
    return `${cookieStoreId}::gmail::${origin.toLowerCase()}`;
  }
  return `${cookieStoreId}::outlook::${host.toLowerCase()}`;
}

function scoreDiscoveredTab(
  tab: browser.Tabs.Tab,
  info: ContentAccountInfo,
  provider: MailProvider,
  effectiveOrigin: string,
): number {
  let score = 0;
  if (info.email && !isPlaceholderEmail(info.email)) score += 100;
  if (provider === 'zoho' && /(?:^|\/\/)mail\.zoho\./i.test(effectiveOrigin)) score += 60;
  if (!tab.discarded) score += 25;
  if (tab.status === 'complete') score += 10;
  if (tab.active) score += 5;
  return score;
}

/**
 * Discovers all open supported mail tabs:
 * - Firefox build: Outlook Web across all Firefox Multi-Account Containers
 * - Chrome build: Gmail (including /mail/u/0, /u/1, /u/2...) and Zoho Mail tabs
 *
 * Multiple tabs belonging to the same browser login session (e.g. multiple Zoho Workplace /
 * Zoho Mail tabs across Chrome windows, or multiple tabs on Gmail /mail/u/0) are deduplicated
 * into ONE account, preferring the tab with the live Mail UI (`mail.zoho.*`) over dashboards.
 */
export async function discoverOutlookAccounts(): Promise<OutlookAccount[]> {
  const [tabs, containerMap, existingAccounts] = await Promise.all([
    browser.tabs.query({ url: getActiveMailUrlPatterns() }),
    getContainerMap(),
    db.accounts.toArray(),
  ]);

  const seenTabIds = new Set<number>();
  const candidates: DiscoveredCandidate[] = [];
  const today = getLocalDateString();
  const useContainers = supportsFirefoxContainers();

  // Phase 1: Inspect every matching open tab once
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
    let host =
      resolvedProvider === 'gmail'
        ? 'mail.google.com'
        : resolvedProvider === 'zoho'
        ? 'zoho.com'
        : 'outlook.live.com';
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

    const effectiveOrigin = info.origin || origin;
    const realEmail =
      info.email && !isPlaceholderEmail(info.email) ? info.email.trim().toLowerCase() : undefined;
    const sessionGroupKey = buildSessionGroupKey(resolvedProvider, cookieStoreId, host, origin);

    candidates.push({
      tabId: tab.id,
      provider: resolvedProvider,
      cookieStoreId,
      sessionGroupKey,
      host,
      origin: effectiveOrigin,
      realEmail,
      displayName: info.displayName?.trim() || undefined,
      badge,
      score: scoreDiscoveredTab(tab, info, resolvedProvider, effectiveOrigin),
    });
  }

  // Phase 2: Propagate any real email detected in a session group to sibling tabs of that session
  const realEmailBySessionGroup = new Map<string, string>();
  const displayNameBySessionGroup = new Map<string, string>();
  for (const c of candidates) {
    if (c.realEmail && !realEmailBySessionGroup.has(c.sessionGroupKey)) {
      realEmailBySessionGroup.set(c.sessionGroupKey, c.realEmail);
    }
    if (c.displayName && !displayNameBySessionGroup.has(c.sessionGroupKey)) {
      displayNameBySessionGroup.set(c.sessionGroupKey, c.displayName);
    }
  }

  // Phase 3: Deduplicate to a single highest-scoring tab per accountKey
  const bestByAccountKey = new Map<
    string,
    { candidate: DiscoveredCandidate; email: string; displayName: string }
  >();
  const winningKeyByCookieStore = new Map<string, string>();

  for (const c of candidates) {
    const resolvedRealEmail = c.realEmail || realEmailBySessionGroup.get(c.sessionGroupKey);
    const email =
      resolvedRealEmail || makeFallbackAccountEmail(c.provider, c.host, c.origin);
    const accountKey = makeAccountKey(c.cookieStoreId, email);
    const displayName = c.displayName || displayNameBySessionGroup.get(c.sessionGroupKey) || '';

    const existing = bestByAccountKey.get(accountKey);
    if (!existing || c.score > existing.candidate.score) {
      bestByAccountKey.set(accountKey, {
        candidate: c,
        email,
        displayName: displayName || existing?.displayName || '',
      });
    } else if (!existing.displayName && displayName) {
      existing.displayName = displayName;
    }
  }

  const seenOnlineKeys = new Set<string>();
  const retiredPlaceholderKeys = new Map<string, string>(); // oldKey -> replacementKey

  // Upsert winning deduplicated accounts
  for (const [accountKey, entry] of bestByAccountKey.entries()) {
    seenOnlineKeys.add(accountKey);
    if (!winningKeyByCookieStore.has(entry.candidate.cookieStoreId)) {
      winningKeyByCookieStore.set(entry.candidate.cookieStoreId, accountKey);
    }

    const prev = await db.accounts.get(accountKey);
    // If migrating from a retired placeholder in the same cookieStoreId, preserve its senderProfile
    const legacyPlaceholder = !prev
      ? existingAccounts.find(
          (acc) =>
            isPlaceholderEmail(acc.email) &&
            acc.cookieStoreId === entry.candidate.cookieStoreId &&
            acc.accountKey !== accountKey,
        )
      : undefined;

    const inheritedProfile = legacyPlaceholder?.senderProfile
      ? {
          ...legacyPlaceholder.senderProfile,
          email:
            legacyPlaceholder.senderProfile.email &&
            !isPlaceholderEmail(legacyPlaceholder.senderProfile.email)
              ? legacyPlaceholder.senderProfile.email
              : isPlaceholderEmail(entry.email)
              ? ''
              : entry.email,
        }
      : undefined;

    const updated: OutlookAccount = {
      accountKey,
      provider: entry.candidate.provider,
      email: entry.email,
      displayName: entry.displayName || prev?.displayName || '',
      cookieStoreId: entry.candidate.cookieStoreId,
      containerName: entry.candidate.badge.name,
      containerColor: entry.candidate.badge.color,
      origin: entry.candidate.origin,
      lastTabId: entry.candidate.tabId,
      status: 'online',
      senderProfile:
        prev?.senderProfile ??
        inheritedProfile ??
        defaultSenderProfile(isPlaceholderEmail(entry.email) ? '' : entry.email, entry.displayName),
      dailySentCount: prev && prev.dailyCountDate === today ? prev.dailySentCount : 0,
      dailyCountDate: today,
      updatedAt: Date.now(),
    };

    await db.accounts.put(updated);
  }

  // Phase 4: Clean up disallowed accounts, stale/legacy placeholders, and closed tabs
  for (const acc of existingAccounts) {
    if (!isAllowedProviderForBuild(acc.provider)) {
      await db.accounts.delete(acc.accountKey);
      continue;
    }
    if (isPlaceholderEmail(acc.email)) {
      if (!seenOnlineKeys.has(acc.accountKey)) {
        const replacement = winningKeyByCookieStore.get(acc.cookieStoreId);
        if (replacement && replacement !== acc.accountKey) {
          retiredPlaceholderKeys.set(acc.accountKey, replacement);
        }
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

  // Seamlessly migrate any saved campaigns referencing deleted legacy tab-<id> placeholders
  if (retiredPlaceholderKeys.size > 0) {
    const campaigns = await db.campaigns.toArray();
    for (const c of campaigns) {
      const nextPrimary = retiredPlaceholderKeys.get(c.accountKey) ?? c.accountKey;
      const nextList = c.accountKeys
        ? Array.from(new Set(c.accountKeys.map((k) => retiredPlaceholderKeys.get(k) ?? k)))
        : undefined;
      const changed =
        nextPrimary !== c.accountKey ||
        JSON.stringify(nextList ?? []) !== JSON.stringify(c.accountKeys ?? []);
      if (changed) {
        await db.campaigns.update(c.id, {
          accountKey: nextPrimary,
          ...(nextList ? { accountKeys: nextList } : {}),
          updatedAt: Date.now(),
        });
      }
    }
  }

  const all = await db.accounts.orderBy('updatedAt').reverse().toArray();
  return all.filter((acc) => isAllowedProviderForBuild(acc.provider) && acc.status === 'online');
}

/**
 * Immediately marks/cleans up any account bound to a tab that was just closed so UI only shows open tabs.
 */
export async function markAccountTabClosed(tabId: number): Promise<void> {
  const all = await db.accounts.toArray();
  for (const acc of all) {
    if (acc.lastTabId !== tabId) continue;
    if (isPlaceholderEmail(acc.email)) {
      await db.accounts.delete(acc.accountKey);
    } else {
      await db.accounts.update(acc.accountKey, {
        status: 'tab_closed',
        lastTabId: undefined,
        updatedAt: Date.now(),
      });
    }
  }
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

function doesTabMatchAccount(
  account: OutlookAccount,
  tab: browser.Tabs.Tab,
  info: ContentAccountInfo,
  isPlaceholder: boolean,
): boolean {
  if (!info.loggedIn) return false;
  if (info.provider && info.provider !== account.provider) return false;

  if (account.provider === 'gmail' && isPlaceholder) {
    const expectedSlot = account.origin.match(/\/mail\/u\/\d+/i)?.[0]?.toLowerCase();
    const actualSlot = (info.origin || tab.url || '').match(/\/mail\/u\/\d+/i)?.[0]?.toLowerCase();
    if (expectedSlot && actualSlot && expectedSlot !== actualSlot) {
      return false;
    }
  }

  return (
    isPlaceholder ||
    !info.email ||
    info.email.toLowerCase() === account.email.toLowerCase()
  );
}

/**
 * Resolves a live, verified tabId for a specific accountKey across Firefox containers or Chrome tabs.
 * For Zoho, prefers an open tab hosting the live Mail UI (`mail.zoho.*`) over Workplace dashboards.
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
        if (info && doesTabMatchAccount(account, tab, info, isPlaceholder)) {
          const isZohoDashboardOnly =
            account.provider === 'zoho' && !/(?:^|\/\/)mail\.zoho\./i.test(info.origin || '');
          if (!isZohoDashboardOnly) {
            return account.lastTabId;
          }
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
  let bestTab: { id: number; origin: string; score: number } | null = null;

  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const inferred = inferProviderFromUrl(tab.url);
    if (inferred && inferred !== account.provider) continue;
    const info = await queryTabAccountInfo(tab.id);
    if (info && doesTabMatchAccount(account, tab, info, isPlaceholder)) {
      const effectiveOrigin = info.origin || account.origin;
      const resolvedProvider: MailProvider = account.provider ?? inferred ?? 'outlook';
      const score = scoreDiscoveredTab(tab, info, resolvedProvider, effectiveOrigin);
      if (!bestTab || score > bestTab.score) {
        bestTab = { id: tab.id, origin: effectiveOrigin, score };
      }
    }
  }

  if (bestTab) {
    await db.accounts.update(accountKey, {
      lastTabId: bestTab.id,
      origin: bestTab.origin,
      status: 'online',
      updatedAt: Date.now(),
    });
    return bestTab.id;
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
