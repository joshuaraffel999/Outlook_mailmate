import type { ContentAccountInfo } from '../shared/types';

const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

function isLoginPage(): boolean {
  const host = window.location.hostname.toLowerCase();
  if (host.includes('login.microsoftonline') || host.includes('login.live.com')) {
    return true;
  }
  const hasPasswordInput = Boolean(document.querySelector('input[type="password"]'));
  const hasMailUi = Boolean(
    document.querySelector('button[aria-label^="New mail"], #O365_MainLink_Me, [role="tree"]'),
  );
  return hasPasswordInput && !hasMailUi;
}

function parseAccountManagerLabel(label: string): { email?: string; displayName?: string } {
  const emailMatch = label.match(EMAIL_RE);
  if (!emailMatch) return {};
  const email = emailMatch[0].toLowerCase();

  // Typical Outlook ARIA format: "Account manager for Alice Smith (alice@company.com)"
  const nameMatch = label.match(/Account manager for\s+(.+?)\s*(?:\(|$)/i);
  const displayName = nameMatch
    ? nameMatch[1].replace(emailMatch[0], '').trim()
    : undefined;

  return { email, displayName };
}

function scanStorageForMailboxEmail(): string | undefined {
  const storages: Storage[] = [];
  try {
    storages.push(window.sessionStorage);
  } catch {
    // ignore
  }
  try {
    storages.push(window.localStorage);
  } catch {
    // ignore
  }

  const keyHints = ['upn', 'smtp', 'user', 'account', 'mailbox', 'owa', 'msal', 'login_hint'];

  for (const store of storages) {
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (!key) continue;
        const lowerKey = key.toLowerCase();
        if (!keyHints.some((h) => lowerKey.includes(h))) continue;

        const val = store.getItem(key) ?? '';
        if (!val || val.length > 20_000) continue;

        // Look for explicit email/UPN JSON keys first
        const upnMatch = val.match(
          /"(?:userPrincipalName|username|smtpAddress|emailAddress|EmailAddress|upn|mail)"\s*:\s*"([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})"/i,
        );
        if (upnMatch) {
          return upnMatch[1].toLowerCase();
        }
      }
    } catch {
      // ignore storage read error
    }
  }
  return undefined;
}

/**
 * Passively reads the logged-in Outlook mailbox email & display name in THIS tab
 * without clicking any menu or stealing focus.
 */
export function detectOutlookAccount(): ContentAccountInfo {
  const origin = window.location.origin;

  if (isLoginPage()) {
    return { loggedIn: false, origin };
  }

  // Strategy 1: O365 / Outlook Account Manager button ARIA label or title
  const meSelectors = [
    '#O365_MainLink_Me',
    'button[id*="O365_MainLink_Me"]',
    'button[aria-label*="Account manager"]',
    'button[aria-label*="@"]',
    '[data-testid="MeControl"] button',
  ];
  for (const sel of meSelectors) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const combined = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.textContent ?? ''}`;
    const parsed = parseAccountManagerLabel(combined);
    if (parsed.email) {
      return {
        loggedIn: true,
        email: parsed.email,
        displayName: parsed.displayName,
        origin,
      };
    }
  }

  // Strategy 2: Check document title (e.g. "Mail - Alice Smith - Outlook" or email in title)
  const titleEmail = document.title.match(EMAIL_RE);
  if (titleEmail) {
    return {
      loggedIn: true,
      email: titleEmail[0].toLowerCase(),
      origin,
    };
  }

  // Strategy 3: Check left navigation / mailbox header elements carrying an email address
  const labeledNodes = document.querySelectorAll('[title*="@"], [aria-label*="@"]');
  for (const node of Array.from(labeledNodes).slice(0, 40)) {
    const text = `${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('title') ?? ''}`;
    // Skip email list items ("Unread ...", "From ...")
    if (/^(unread|from |re:|fw:|fwd:)/i.test(text.trim())) continue;
    const match = text.match(EMAIL_RE);
    if (match) {
      return {
        loggedIn: true,
        email: match[0].toLowerCase(),
        origin,
      };
    }
  }

  // Strategy 4: Read OWA/MSAL session metadata scoped to this tab's container
  const storageEmail = scanStorageForMailboxEmail();
  if (storageEmail) {
    return {
      loggedIn: true,
      email: storageEmail,
      origin,
    };
  }

  // Logged in UI present, but email couldn't be extracted yet
  const hasMailShell = Boolean(
    document.querySelector('button[aria-label^="New mail"], #O365_MainLink_Me, [role="navigation"]'),
  );
  if (hasMailShell) {
    return {
      loggedIn: true,
      email: undefined,
      origin,
    };
  }

  return { loggedIn: false, origin };
}
