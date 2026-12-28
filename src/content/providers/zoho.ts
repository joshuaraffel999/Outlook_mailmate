import type { ContentAccountInfo, ContentSendResult, SendEmailPayload } from '../../shared/types';
import { isPlaceholderEmail } from '../../shared/platform';
import { delayMs, isElementVisible, waitForElement, waitUntil } from '../outlookSelectors';

const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

let activeZohoController: AbortController | null = null;

export function abortActiveZohoSend(): void {
  if (activeZohoController) {
    activeZohoController.abort();
    activeZohoController = null;
  }
}

function robustClick(el: HTMLElement): void {
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  } catch {
    // ignore in jsdom
  }
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.click();
}

function setInputVal(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }),
  );
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function dispatchKey(el: HTMLElement, key: string, code: string, keyCode: number): void {
  const init: KeyboardEventInit = {
    key,
    code,
    keyCode,
    which: keyCode,
    bubbles: true,
    cancelable: true,
  };
  el.dispatchEvent(new KeyboardEvent('keydown', init));
  el.dispatchEvent(new KeyboardEvent('keypress', init));
  el.dispatchEvent(new KeyboardEvent('keyup', init));
}

const EXACT_EMAIL_RE = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

function scanZohoStorageEmail(): string | undefined {
  const stores: Storage[] = [];
  try {
    stores.push(window.sessionStorage);
  } catch {
    // ignore
  }
  try {
    stores.push(window.localStorage);
  } catch {
    // ignore
  }
  for (const store of stores) {
    try {
      const limit = Math.min(store.length, 150);
      for (let i = 0; i < limit; i++) {
        const key = store.key(i);
        if (!key) continue;
        const val = (store.getItem(key) ?? '').trim();
        if (!val || val.length > 50_000) continue;

        // Direct plain-string email stored under a user/account/zoho key
        const unquoted = val.replace(/^["']|["']$/g, '').trim();
        if (
          EXACT_EMAIL_RE.test(unquoted) &&
          /user|mail|account|zuid|from|email|login|profile|zm|wp/i.test(key) &&
          isLikelyOwnMailboxEmail(unquoted)
        ) {
          return unquoted.toLowerCase();
        }

        // JSON payload with Zoho email fields
        const m = val.match(
          /"(?:emailAddress|primaryEmailAddress|mailId|mail_id|primaryEmail|email|eMail|fromAddress|sendMailAddress|accountEmail|userEmail|loginName|userName|EMAIL_ID|zmail)"\s*:\s*"([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})"/i,
        );
        if (m && isLikelyOwnMailboxEmail(m[1])) {
          return m[1].toLowerCase();
        }
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

const SYSTEM_OR_SENDER_EMAIL_RE =
  /^(mailer-daemon|postmaster|noreply|no-reply|donotreply|do-not-reply|welcome|notification|notifications|support|info|bounce)@/i;

function isLikelyOwnMailboxEmail(email: string): boolean {
  const lower = email.trim().toLowerCase();
  if (!lower) return false;
  if (SYSTEM_OR_SENDER_EMAIL_RE.test(lower)) return false;
  if (lower.endsWith('@zohoaccounts.com')) return false;
  return true;
}

function isInsideMessageList(el: Element): boolean {
  return Boolean(
    el.closest(
      '[role="list"], [role="grid"], [role="row"], [role="listitem"], .zmList, .zmLContent, .zmListView, [class*="MailList" i]',
    ),
  );
}

/**
 * Passively reads the logged-in Zoho Mail address & display name for THIS tab/frame.
 */
export function detectZohoAccount(): ContentAccountInfo {
  const origin = window.location.origin;
  const host = window.location.hostname.toLowerCase();

  if (host.startsWith('accounts.zoho')) {
    return { loggedIn: false, origin, provider: 'zoho' };
  }

  // Strategy 1: Zoho header profile / account elements carrying email
  const selectors = [
    '[data-testid*="profile" i]',
    '#ztb-profile-image',
    '.ztb-profile',
    '.zmUserMail',
    '.zmUserEmail',
    '.zmLHSAccount',
    '[data-account-email]',
    '.zmAppHeader [title*="@"]',
    '.zmAppHeader [aria-label*="@"]',
    'header [title*="@"]',
    'header [aria-label*="@"]',
    '[data-email*="@"]',
  ];
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel);
    for (const el of Array.from(nodes)) {
      if (isInsideMessageList(el)) continue;
      const combined = `${el.getAttribute('data-account-email') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${el.getAttribute('data-email') ?? ''} ${el.textContent ?? ''}`;
      const m = combined.match(EMAIL_RE);
      if (m && isLikelyOwnMailboxEmail(m[0])) {
        return { loggedIn: true, email: m[0].toLowerCase(), origin, provider: 'zoho' };
      }
    }
  }

  // Strategy 1b: Meta tags carrying logged-in user email
  const metas = document.querySelectorAll('meta[name*="email" i], meta[name*="user" i]');
  for (const meta of Array.from(metas)) {
    const content = meta.getAttribute('content') ?? '';
    const m = content.match(EMAIL_RE);
    if (m && isLikelyOwnMailboxEmail(m[0])) {
      return { loggedIn: true, email: m[0].toLowerCase(), origin, provider: 'zoho' };
    }
  }

  // Strategy 2: document.title
  const titleMatch = document.title.match(EMAIL_RE);
  if (titleMatch && isLikelyOwnMailboxEmail(titleMatch[0])) {
    return { loggedIn: true, email: titleMatch[0].toLowerCase(), origin, provider: 'zoho' };
  }

  // Strategy 3: Broad scan outside message list
  const labeled = document.querySelectorAll('[title*="@"], [aria-label*="@"], [data-email*="@"]');
  for (const el of Array.from(labeled).slice(0, 60)) {
    if (isInsideMessageList(el)) continue;
    const text = `${el.getAttribute('data-email') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`;
    if (/^(unread|from |re:|fw:|fwd:|to )/i.test(text.trim())) continue;
    const m = text.match(EMAIL_RE);
    if (m && isLikelyOwnMailboxEmail(m[0])) {
      return { loggedIn: true, email: m[0].toLowerCase(), origin, provider: 'zoho' };
    }
  }

  // Strategy 4: Zoho storage hints
  const storageEmail = scanZohoStorageEmail();
  if (storageEmail && isLikelyOwnMailboxEmail(storageEmail)) {
    return { loggedIn: true, email: storageEmail, origin, provider: 'zoho' };
  }

  // Strategy 5: If on mail.zoho.* or workplace.zoho.* without a password login form, treat as signed in
  const hasPasswordForm = Boolean(document.querySelector('input[type="password"]'));
  const hasZohoShell = Boolean(
    document.querySelector(
      'button[data-action="compose"], .zmLNewMail, .zmbtn__newmail, button[aria-label="New Mail"], [class*="zm"]',
    ),
  );
  if (!hasPasswordForm && (hasZohoShell || /^(mail|workplace)\.zoho\./i.test(host))) {
    return { loggedIn: true, email: undefined, origin, provider: 'zoho' };
  }

  return { loggedIn: false, origin, provider: 'zoho' };
}

function isZohoChevron(el: HTMLElement): boolean {
  const aria = (el.getAttribute('aria-label') ?? '').toLowerCase();
  const title = (el.getAttribute('title') ?? '').toLowerCase();
  const text = (el.textContent ?? '').trim().toLowerCase();
  if (/dropdown|more|options|menu|arrow|chevron|schedule/i.test(`${aria} ${title}`)) {
    return true;
  }
  return el.getAttribute('aria-haspopup') === 'menu' && text.length === 0;
}

export function findZohoNewMailButton(): HTMLElement | null {
  const direct = [
    'button[data-action="compose"]',
    '[data-action="compose"]',
    'button[aria-label="New Mail"]',
    '[role="button"][aria-label="New Mail"]',
    'button[title="New Mail"]',
    'a[title="New Mail"]',
    '.zmbtn__newmail',
    '.zmLHSNewBtn',
    '.zmLNewMail button',
    '.zmLNewMail a',
    '[data-testid="compose-button"]',
  ];
  for (const sel of direct) {
    try {
      const nodes = document.querySelectorAll(sel);
      for (const n of Array.from(nodes)) {
        if (n instanceof HTMLElement && !isZohoChevron(n) && isElementVisible(n)) {
          return n;
        }
      }
    } catch {
      // skip
    }
  }

  // Check interactive buttons, links, and Zoho split-button spans/divs with exact text "New Mail"
  const clickables = document.querySelectorAll('button, a, [role="button"], [role="menuitem"]');
  for (const btn of Array.from(clickables)) {
    if (!(btn instanceof HTMLElement) || isZohoChevron(btn)) continue;
    const text = (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
    const aria = (btn.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
    const title = (btn.getAttribute('title') ?? '').replace(/\s+/g, ' ').trim();
    if (
      (/^new\s+mail$/i.test(text) ||
        /^new\s+mail$/i.test(aria) ||
        /^new\s+mail$/i.test(title) ||
        /^compose$/i.test(text)) &&
      isElementVisible(btn)
    ) {
      return btn;
    }
  }

  // Fallback for Zoho's custom non-button SplitButton (<span class="...">New Mail</span> inside a <div>)
  const leaves = document.querySelectorAll('span, div, p');
  for (const el of Array.from(leaves)) {
    if (!(el instanceof HTMLElement) || el.children.length > 0) continue;
    const txt = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!/^new\s+mail$/i.test(txt)) continue;
    if (!isElementVisible(el)) continue;
    const target = (el.closest('button, a, [role="button"]') as HTMLElement | null) ?? el;
    if (!isZohoChevron(target)) return target;
  }

  return null;
}

function findZohoSubjectInput(): HTMLInputElement | null {
  const selectors = [
    'input[placeholder="Subject"]',
    'input[aria-label="Subject"]',
    'input[placeholder*="Subject" i]',
    'input[aria-label*="Subject" i]',
    'input.zmSubject',
    'input[name="subject"]',
  ];
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel);
    for (const n of Array.from(nodes)) {
      if (n instanceof HTMLInputElement && isElementVisible(n)) return n;
    }
  }
  return null;
}

function findZohoRecipientField(field: 'to' | 'cc' | 'bcc'): HTMLInputElement | null {
  const cap = field.charAt(0).toUpperCase() + field.slice(1);
  const direct = [
    `input[aria-label="${cap}"]`,
    `input[aria-label^="${cap} " i]`,
    `input[data-field="${field}"]`,
    `.zmCompose${cap} input`,
    `[data-testid="compose-${field}"] input`,
  ];
  for (const sel of direct) {
    const nodes = document.querySelectorAll(sel);
    for (const n of Array.from(nodes)) {
      if (n instanceof HTMLInputElement && isElementVisible(n)) return n;
    }
  }

  // Structural fallback: find label/button "To"/"Cc"/"Bcc" and grab sibling input
  const exactRe = new RegExp(`^${field}$`, 'i');
  const labels = document.querySelectorAll('button, label, span');
  for (const el of Array.from(labels)) {
    if (!(el instanceof HTMLElement)) continue;
    if (!exactRe.test((el.textContent ?? '').trim())) continue;
    if (!isElementVisible(el)) continue;
    let parent = el.parentElement;
    for (let depth = 0; depth < 3 && parent; depth++) {
      const inp = parent.querySelector('input[type="text"], input[type="email"], input:not([type])');
      if (inp instanceof HTMLInputElement && isElementVisible(inp)) {
        const ph = (inp.placeholder ?? '').toLowerCase();
        if (!ph.includes('subject') && !ph.includes('search')) {
          return inp;
        }
      }
      parent = parent.parentElement;
    }
  }
  return null;
}

function findZohoToggle(field: 'cc' | 'bcc'): HTMLElement | null {
  const exactRe = new RegExp(`^${field}$`, 'i');
  const nodes = document.querySelectorAll('button, [role="button"], span[role="link"], a');
  for (const el of Array.from(nodes)) {
    if (!(el instanceof HTMLElement)) continue;
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    if ((exactRe.test(text) || exactRe.test(aria)) && isElementVisible(el)) {
      return el;
    }
  }
  return null;
}

function findZohoBodyTarget(): { el: HTMLElement; doc: Document } | null {
  // Strategy A: Inline contenteditable editor
  const ceSelectors = [
    'div.ze_area[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"][aria-label*="Message" i]',
    '.zmEditor [contenteditable="true"]',
    'div[contenteditable="true"][aria-multiline="true"]',
  ];
  for (const sel of ceSelectors) {
    const el = document.querySelector(sel);
    if (isElementVisible(el)) return { el, doc: document };
  }

  // Strategy B: Zoho Mail iframe-based rich text editor
  const iframes = document.querySelectorAll(
    'iframe.ze_area, iframe[title*="Rich Text" i], iframe[id*="editor" i], .zmEditor iframe',
  );
  for (const frame of Array.from(iframes)) {
    if (!(frame instanceof HTMLIFrameElement) || !isElementVisible(frame)) continue;
    try {
      const idoc = frame.contentDocument;
      if (idoc?.body) {
        return { el: idoc.body, doc: idoc };
      }
    } catch {
      // Cross-origin iframe -> skip
    }
  }
  return null;
}

function findZohoSendButton(): HTMLElement | null {
  const direct = [
    'button[aria-label="Send"]',
    'button[title="Send"]',
    'button.zmBtnSend',
    'button[data-action="send"]',
    '[data-testid="send-button"]',
  ];
  for (const sel of direct) {
    const el = document.querySelector(sel);
    if (isElementVisible(el)) return el;
  }

  const buttons = document.querySelectorAll('button, [role="button"]');
  for (const btn of Array.from(buttons)) {
    if (!(btn instanceof HTMLElement)) continue;
    const text = (btn.textContent ?? '').trim();
    const aria = (btn.getAttribute('aria-label') ?? '').trim();
    if (/schedule|later|dropdown|more/i.test(`${text} ${aria}`)) continue;
    if ((/^send$/i.test(text) || /^send$/i.test(aria)) && isElementVisible(btn)) {
      return btn;
    }
  }
  return null;
}

function detectZohoRateLimitAlert(): string | null {
  const alerts = document.querySelectorAll('[role="alert"], [role="dialog"], .zmToast, .zmAlert');
  const patterns = [
    /mail sending limit/i,
    /daily.*limit/i,
    /blocked from sending/i,
    /unusual activity/i,
    /captcha/i,
    /session.*expired/i,
  ];
  for (const el of Array.from(alerts)) {
    if (!(el instanceof HTMLElement)) continue;
    const text = (el.textContent ?? '').trim();
    if (text && text.length < 400 && patterns.some((p) => p.test(text)) && isElementVisible(el)) {
      return text.slice(0, 220);
    }
  }
  return null;
}

async function addZohoRecipients(
  field: 'to' | 'cc' | 'bcc',
  emails: string[],
  signal?: AbortSignal,
): Promise<{ ok: boolean; error?: string }> {
  let input = findZohoRecipientField(field);
  if (!input && (field === 'cc' || field === 'bcc')) {
    const toggle = findZohoToggle(field);
    if (toggle) {
      robustClick(toggle);
      input = await waitForElement(() => findZohoRecipientField(field), 4_000, signal);
    }
  }
  if (!input) {
    return { ok: false, error: `Could not locate Zoho Mail "${field.toUpperCase()}" field.` };
  }

  for (const rawEmail of emails) {
    if (signal?.aborted) return { ok: false, error: 'Stopped by user.' };
    const email = rawEmail.trim();
    if (!email) continue;

    const current = findZohoRecipientField(field) ?? input;
    current.focus({ preventScroll: true });
    setInputVal(current, email);
    await delayMs(140, signal);
    dispatchKey(current, 'Enter', 'Enter', 13);
    await delayMs(180, signal);

    if (current.value.trim().toLowerCase() === email.toLowerCase()) {
      dispatchKey(current, 'Tab', 'Tab', 9);
      await delayMs(140, signal);
    }
  }

  return { ok: true };
}

export async function sendEmailInZohoTab(payload: SendEmailPayload): Promise<ContentSendResult> {
  abortActiveZohoSend();
  const controller = new AbortController();
  activeZohoController = controller;
  const { signal } = controller;

  try {
    const account = detectZohoAccount();
    if (!account.loggedIn) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'NOT_LOGGED_IN',
        error: 'Zoho Mail tab is not signed in. Please sign in and resume.',
      };
    }
    const expectedIsPlaceholder = isPlaceholderEmail(payload.expectedEmail);
    if (
      payload.expectedEmail &&
      !expectedIsPlaceholder &&
      account.email &&
      account.email.toLowerCase() !== payload.expectedEmail.toLowerCase()
    ) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'ACCOUNT_MISMATCH',
        error: `Account safety check failed: Zoho tab is signed into "${account.email}" instead of "${payload.expectedEmail}".`,
      };
    }

    const preAlert = detectZohoRateLimitAlert();
    if (preAlert) {
      return { ok: false, mode: payload.dryRunMode, code: 'RATE_LIMITED', error: preAlert };
    }

    const prevSubject = findZohoSubjectInput();
    const newMailBtn = await waitForElement(() => findZohoNewMailButton(), 6_000, signal);
    if (newMailBtn) {
      robustClick(newMailBtn);
    } else {
      // Fallback: Zoho Mail native "c" compose shortcut
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      dispatchKey(document.body, 'c', 'KeyC', 67);
    }

    const subjectInput = await waitForElement(
      () => {
        const s = findZohoSubjectInput();
        if (!s) return null;
        if (prevSubject && s === prevSubject && s.value.trim().length > 0) return null;
        return s;
      },
      10_000,
      signal,
    );
    const bodyTarget = await waitForElement(
      () => findZohoBodyTarget()?.el ?? null,
      10_000,
      signal,
    );

    if (!subjectInput || !bodyTarget) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: newMailBtn ? 'COMPOSE_FAILED' : 'UI_NOT_READY',
        error: newMailBtn
          ? 'Clicked Zoho "New Mail", but the compose pane did not finish loading.'
          : 'Could not find Zoho Mail "New Mail" button. Make sure the Mail tab is open in Zoho Workplace.',
      };
    }

    if (payload.to.length > 0) {
      const r = await addZohoRecipients('to', payload.to, signal);
      if (!r.ok) return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: r.error };
    }
    if (payload.cc && payload.cc.length > 0) {
      const r = await addZohoRecipients('cc', payload.cc, signal);
      if (!r.ok) return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: r.error };
    }
    if (payload.bcc && payload.bcc.length > 0) {
      const r = await addZohoRecipients('bcc', payload.bcc, signal);
      if (!r.ok) return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: r.error };
    }

    subjectInput.focus({ preventScroll: true });
    setInputVal(subjectInput, payload.subject);
    await delayMs(140, signal);

    // Populate body (works for both inline contenteditable and iframe body)
    bodyTarget.focus({ preventScroll: true });
    const wrapper = bodyTarget.ownerDocument.createElement('div');
    wrapper.innerHTML = payload.bodyHtml;
    const sig = bodyTarget.querySelector('.zmSignature, [data-zoho-signature]');
    if (sig && sig.parentElement === bodyTarget) {
      bodyTarget.insertBefore(wrapper, sig);
    } else {
      bodyTarget.innerHTML = payload.bodyHtml;
    }
    bodyTarget.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: payload.bodyText }),
    );
    await delayMs(250, signal);

    if (signal.aborted) {
      return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: 'Stopped by user.' };
    }

    if (payload.dryRunMode === 'save_draft') {
      const saveDraftBtn = document.querySelector(
        'button[aria-label*="Save Draft" i], button[title*="Save Draft" i], button[data-action="savedraft"]',
      );
      if (saveDraftBtn instanceof HTMLElement && isElementVisible(saveDraftBtn)) {
        robustClick(saveDraftBtn);
      } else {
        bodyTarget.dispatchEvent(
          new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }),
        );
      }
      await delayMs(1800, signal);
      return { ok: true, mode: 'save_draft' };
    }

    const sendBtn = await waitForElement(() => findZohoSendButton(), 6_000, signal);
    if (!sendBtn) {
      return { ok: false, mode: 'off', code: 'SEND_FAILED', error: 'Could not find Zoho Send button.' };
    }
    robustClick(sendBtn);

    const dismissed = await waitUntil(
      () => {
        if (detectZohoRateLimitAlert()) return true;
        return !document.body.contains(subjectInput) || !isElementVisible(subjectInput);
      },
      15_000,
      signal,
    );

    const postAlert = detectZohoRateLimitAlert();
    if (postAlert) {
      return { ok: false, mode: 'off', code: 'RATE_LIMITED', error: postAlert };
    }
    if (!dismissed) {
      return {
        ok: false,
        mode: 'off',
        code: 'SEND_FAILED',
        error: 'Clicked Zoho Send, but the compose pane stayed open.',
      };
    }

    return { ok: true, mode: 'off' };
  } finally {
    if (activeZohoController === controller) {
      activeZohoController = null;
    }
  }
}
