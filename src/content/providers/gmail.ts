import type { ContentAccountInfo, ContentSendResult, SendEmailPayload } from '../../shared/types';
import { isPlaceholderEmail } from '../../shared/platform';
import { delayMs, isElementVisible, waitForElement, waitUntil } from '../outlookSelectors';

const EMAIL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/;

let activeGmailController: AbortController | null = null;

export function abortActiveGmailSend(): void {
  if (activeGmailController) {
    activeGmailController.abort();
    activeGmailController = null;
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

function getGmailSlotOrigin(): string {
  // Preserve Gmail multi-account slot path: https://mail.google.com/mail/u/0 (or /u/1, /u/2...)
  const match = window.location.pathname.match(/^(\/mail\/u\/\d+)/);
  return `${window.location.origin}${match ? match[1] : '/mail/u/0'}`;
}

/**
 * Passively reads the logged-in Gmail address & display name for THIS /mail/u/N tab.
 */
export function detectGmailAccount(): ContentAccountInfo {
  const origin = getGmailSlotOrigin();

  // Check if redirected to Google Accounts sign-in
  const host = window.location.hostname.toLowerCase();
  if (host.includes('accounts.google.com')) {
    return { loggedIn: false, origin, provider: 'gmail' };
  }

  // Strategy 1: Google Account button aria-label ("Google Account: Alice Smith\n(alice@gmail.com)")
  const accountLinks = document.querySelectorAll(
    'a[aria-label*="Google Account"], button[aria-label*="Google Account"], a[href*="SignOutOptions"]',
  );
  for (const el of Array.from(accountLinks)) {
    const label = `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`;
    const emailMatch = label.match(EMAIL_RE);
    if (emailMatch) {
      const email = emailMatch[0].toLowerCase();
      const nameMatch = label.match(/Google Account:\s*([^\n(]+)/i);
      return {
        loggedIn: true,
        email,
        displayName: nameMatch ? nameMatch[1].trim() : undefined,
        origin,
        provider: 'gmail',
      };
    }
  }

  // Strategy 2: document.title ("Inbox (5) - alice@gmail.com - Gmail")
  const titleMatch = document.title.match(EMAIL_RE);
  if (titleMatch) {
    return {
      loggedIn: true,
      email: titleMatch[0].toLowerCase(),
      origin,
      provider: 'gmail',
    };
  }

  // Strategy 3: Any element carrying an email in title/aria-label/data-email
  const emailNodes = document.querySelectorAll('[data-email*="@"], [aria-label*="@"]');
  for (const el of Array.from(emailNodes).slice(0, 30)) {
    const combined = `${el.getAttribute('data-email') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
    if (/^(unread|from |re:|fw:|fwd:|to )/i.test(combined.trim())) continue;
    const m = combined.match(EMAIL_RE);
    if (m) {
      return { loggedIn: true, email: m[0].toLowerCase(), origin, provider: 'gmail' };
    }
  }

  // Strategy 4: If on mail.google.com/mail/ and not a password sign-in form, user is signed in
  const hasPasswordForm = Boolean(document.querySelector('input[type="password"]'));
  if (!hasPasswordForm && (host.includes('mail.google.com') || document.querySelector('div[role="button"][gh="cm"]'))) {
    return { loggedIn: true, email: undefined, origin, provider: 'gmail' };
  }

  return { loggedIn: false, origin, provider: 'gmail' };
}

function findGmailComposeButton(): HTMLElement | null {
  const ghBtn = document.querySelector('div[role="button"][gh="cm"], button[gh="cm"]');
  if (isElementVisible(ghBtn)) return ghBtn;

  const buttons = document.querySelectorAll('div[role="button"], button');
  for (const btn of Array.from(buttons)) {
    if (!(btn instanceof HTMLElement)) continue;
    const text = (btn.textContent ?? '').trim();
    if (/^compose$/i.test(text) && isElementVisible(btn)) {
      return btn;
    }
  }
  return null;
}

/**
 * Locates full Gmail compose windows (never matching the inner <form method="POST">
 * which only wraps header fields and excludes Message Body and Send!).
 */
function findGmailComposeDialogs(): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const results: HTMLElement[] = [];

  // Primary: div[role="dialog"] containing subjectbox
  const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]'));
  for (const d of dialogs) {
    if (
      d instanceof HTMLElement &&
      isElementVisible(d) &&
      d.querySelector('input[name="subjectbox"]')
    ) {
      seen.add(d);
      results.push(d);
    }
  }

  // Fallback: climb from any visible subjectbox to the smallest ancestor containing BOTH subjectbox & textbox
  if (results.length === 0) {
    const subjects = Array.from(document.querySelectorAll('input[name="subjectbox"]'));
    for (const subj of subjects) {
      if (!isElementVisible(subj)) continue;
      let cur: HTMLElement | null = subj.parentElement;
      for (let depth = 0; depth < 12 && cur && cur !== document.body; depth++) {
        if (cur.querySelector('div[role="textbox"], div[contenteditable="true"]')) {
          if (!seen.has(cur)) {
            seen.add(cur);
            results.push(cur);
          }
          break;
        }
        cur = cur.parentElement;
      }
    }
  }

  return results;
}

function findGmailRecipientInput(
  dialog: HTMLElement,
  field: 'to' | 'cc' | 'bcc',
): HTMLInputElement | HTMLTextAreaElement | null {
  const cap = field.toUpperCase();
  const selectors =
    field === 'to'
      ? [
          'input[aria-label="To recipients"]',
          'input[aria-label="To"]',
          'input[aria-label^="To" i]',
          'div[name="to"] input[role="combobox"]',
          'div[name="to"] input[type="text"]',
          'div[name="to"] input:not([type])',
          'div[aria-label="To"] input',
          'textarea[name="to"]',
          'input[peoplekit-id]',
          'input[role="combobox"]',
        ]
      : [
          `input[aria-label="${cap} recipients"]`,
          `input[aria-label="${cap}"]`,
          `input[aria-label^="${field}" i]`,
          `div[name="${field}"] input[role="combobox"]`,
          `div[name="${field}"] input[type="text"]`,
          `div[name="${field}"] input:not([type])`,
          `div[aria-label="${cap}" i] input`,
          `textarea[name="${field}"]`,
        ];

  for (const sel of selectors) {
    const nodes = dialog.querySelectorAll(sel);
    for (const n of Array.from(nodes)) {
      if (!(n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement)) continue;
      if (n.name === 'subjectbox') continue;
      if (isElementVisible(n)) return n;
    }
  }

  // Structural fallback: find the visible "To" / "Cc" / "Bcc" label inside dialog and grab its row's input
  const exactRe = new RegExp(`^${field}$`, 'i');
  const labels = dialog.querySelectorAll('span, label, div, td');
  for (const el of Array.from(labels)) {
    if (!(el instanceof HTMLElement) || el.children.length > 1) continue;
    if (!exactRe.test((el.textContent ?? '').trim())) continue;
    if (!isElementVisible(el)) continue;
    let parent = el.parentElement;
    for (let depth = 0; depth < 4 && parent && parent !== dialog; depth++) {
      const inp = parent.querySelector(
        'input[role="combobox"], input[type="text"], input:not([type]), textarea',
      );
      if (
        (inp instanceof HTMLInputElement || inp instanceof HTMLTextAreaElement) &&
        inp.name !== 'subjectbox' &&
        isElementVisible(inp)
      ) {
        return inp;
      }
      parent = parent.parentElement;
    }
  }

  return null;
}

function findGmailRecipientsExpander(dialog: HTMLElement): HTMLElement | null {
  const candidates = dialog.querySelectorAll('div, span');
  for (const el of Array.from(candidates)) {
    if (!(el instanceof HTMLElement) || el.children.length > 2) continue;
    const txt = (el.textContent ?? '').trim();
    if (/^recipients$/i.test(txt) && isElementVisible(el)) {
      return el;
    }
  }
  return null;
}

function findGmailCcBccToggle(dialog: HTMLElement, field: 'cc' | 'bcc'): HTMLElement | null {
  const toggles = dialog.querySelectorAll('span[role="link"], button, [data-tooltip]');
  const exactRe = new RegExp(`^${field}$`, 'i');
  const labelRe = new RegExp(`add\\s+${field}|^${field}\\b`, 'i');
  for (const el of Array.from(toggles)) {
    if (!(el instanceof HTMLElement)) continue;
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    const tooltip = (el.getAttribute('data-tooltip') ?? '').trim();
    if ((exactRe.test(text) || labelRe.test(aria) || labelRe.test(tooltip)) && isElementVisible(el)) {
      return el;
    }
  }
  return null;
}

function findGmailBodyEditor(dialog: HTMLElement): HTMLElement | null {
  const selectors = [
    'div[role="textbox"][aria-label="Message Body"]',
    'div[role="textbox"][g_editable="true"]',
    'div[contenteditable="true"][aria-label*="Message Body" i]',
    'div.Am.Al.editable[contenteditable="true"]',
    'div[role="textbox"][contenteditable="true"]',
  ];
  for (const sel of selectors) {
    const el = dialog.querySelector(sel);
    if (isElementVisible(el)) return el;
  }
  return null;
}

function findGmailSendButton(dialog: HTMLElement): HTMLElement | null {
  const candidates = dialog.querySelectorAll('div[role="button"], button');
  for (const btn of Array.from(candidates)) {
    if (!(btn instanceof HTMLElement)) continue;
    const aria = (btn.getAttribute('aria-label') ?? '').trim();
    const tooltip = (btn.getAttribute('data-tooltip') ?? '').trim();
    const text = (btn.textContent ?? '').trim();
    if (/more send options|schedule send/i.test(`${aria} ${tooltip}`)) continue;
    if (
      (/^send\b/i.test(aria) || /^send\b/i.test(tooltip) || /^send$/i.test(text)) &&
      isElementVisible(btn)
    ) {
      return btn;
    }
  }
  return null;
}

function detectGmailRateLimitAlert(): string | null {
  const alerts = document.querySelectorAll('[role="alert"], [role="alertdialog"], .vh');
  const patterns = [
    /reached a limit for sending mail/i,
    /message was blocked/i,
    /daily sending quota/i,
    /unusual usage/i,
    /verify it('s| is) you/i,
    /sign in again/i,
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

function dialogContainsEmail(dialog: HTMLElement, email: string): boolean {
  const lower = email.toLowerCase();
  if ((dialog.textContent ?? '').toLowerCase().includes(lower)) return true;
  const nodes = dialog.querySelectorAll('[data-hovercard-id], [email], [aria-label], input, textarea');
  for (const n of Array.from(nodes)) {
    if (n instanceof HTMLInputElement || n instanceof HTMLTextAreaElement) {
      if (n.value.toLowerCase().includes(lower)) return true;
    }
    const attrs = `${n.getAttribute('data-hovercard-id') ?? ''} ${n.getAttribute('email') ?? ''} ${n.getAttribute('aria-label') ?? ''}`.toLowerCase();
    if (attrs.includes(lower)) return true;
  }
  return false;
}

async function addGmailRecipients(
  dialog: HTMLElement,
  field: 'to' | 'cc' | 'bcc',
  emails: string[],
  signal?: AbortSignal,
): Promise<{ ok: boolean; error?: string }> {
  let input = findGmailRecipientInput(dialog, field);

  if (!input && field === 'to') {
    // Gmail sometimes shows collapsed "Recipients" placeholder or mounts PeopleKit <input> asynchronously
    const expander = findGmailRecipientsExpander(dialog);
    if (expander) robustClick(expander);
    input = await waitForElement(() => findGmailRecipientInput(dialog, 'to'), 6_000, signal);
  }

  if (!input && (field === 'cc' || field === 'bcc')) {
    const expander = findGmailRecipientsExpander(dialog);
    if (expander) robustClick(expander);
    const toggle = await waitForElement(() => findGmailCcBccToggle(dialog, field), 3_000, signal);
    if (toggle) {
      robustClick(toggle);
      input = await waitForElement(() => findGmailRecipientInput(dialog, field), 5_000, signal);
    }
  }
  if (!input) {
    return { ok: false, error: `Could not find Gmail "${field.toUpperCase()}" recipient input.` };
  }

  for (const rawEmail of emails) {
    if (signal?.aborted) return { ok: false, error: 'Stopped by user.' };
    const email = rawEmail.trim();
    if (!email) continue;

    const currentInput = findGmailRecipientInput(dialog, field) ?? input;
    currentInput.focus({ preventScroll: true });
    setInputVal(currentInput, email);
    await delayMs(140, signal);
    dispatchKey(currentInput, 'Enter', 'Enter', 13);
    await delayMs(180, signal);

    if (currentInput.value.trim().toLowerCase() === email.toLowerCase()) {
      dispatchKey(currentInput, 'Tab', 'Tab', 9);
      await delayMs(140, signal);
    }

    if (!dialogContainsEmail(dialog, email)) {
      return { ok: false, error: `Could not verify recipient "${email}" in Gmail ${field.toUpperCase()}.` };
    }
  }
  return { ok: true };
}

async function populateGmailBody(
  editor: HTMLElement,
  bodyHtml: string,
  bodyText: string,
  signal?: AbortSignal,
): Promise<void> {
  editor.focus({ preventScroll: true });

  let populated = false;
  try {
    if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
      const dt = new DataTransfer();
      dt.setData('text/html', bodyHtml);
      dt.setData('text/plain', bodyText);
      editor.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }),
      );
      await delayMs(160, signal);
      if ((editor.textContent ?? '').trim().length >= Math.min(10, bodyText.trim().length)) {
        populated = true;
      }
    }
  } catch {
    // Fallback below
  }

  if (!populated && !signal?.aborted) {
    const sig = editor.querySelector('.gmail_signature, [data-smartmail="gmail_signature"]');
    const wrapper = document.createElement('div');
    wrapper.innerHTML = bodyHtml;
    if (sig && sig.parentElement === editor) {
      editor.insertBefore(wrapper, sig);
    } else {
      editor.innerHTML = bodyHtml;
    }
    editor.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: bodyText }),
    );
    await delayMs(140, signal);
  }
}

export async function sendEmailInGmailTab(payload: SendEmailPayload): Promise<ContentSendResult> {
  abortActiveGmailSend();
  const controller = new AbortController();
  activeGmailController = controller;
  const { signal } = controller;

  try {
    const account = detectGmailAccount();
    if (!account.loggedIn) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'NOT_LOGGED_IN',
        error: 'Gmail tab is not signed in. Sign in and resume the campaign.',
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
        error: `Account safety check failed: Gmail tab is signed into "${account.email}" instead of "${payload.expectedEmail}".`,
      };
    }

    const preAlert = detectGmailRateLimitAlert();
    if (preAlert) {
      return { ok: false, mode: payload.dryRunMode, code: 'RATE_LIMITED', error: preAlert };
    }

    const existingDialogs = new Set(findGmailComposeDialogs());
    const composeBtn = await waitForElement(() => findGmailComposeButton(), 8_000, signal);
    if (!composeBtn) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'UI_NOT_READY',
        error: 'Could not find the Gmail "Compose" button.',
      };
    }

    robustClick(composeBtn);

    const dialog = await waitForElement(
      () => {
        const all = findGmailComposeDialogs();
        const fresh = all.find((d) => !existingDialogs.has(d));
        return fresh ?? all[all.length - 1] ?? null;
      },
      10_000,
      signal,
    );

    if (!dialog) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'COMPOSE_FAILED',
        error: 'Gmail compose dialog did not open.',
      };
    }

    if (payload.to.length > 0) {
      const r = await addGmailRecipients(dialog, 'to', payload.to, signal);
      if (!r.ok) return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: r.error };
    }
    if (payload.cc && payload.cc.length > 0) {
      const r = await addGmailRecipients(dialog, 'cc', payload.cc, signal);
      if (!r.ok) return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: r.error };
    }
    if (payload.bcc && payload.bcc.length > 0) {
      const r = await addGmailRecipients(dialog, 'bcc', payload.bcc, signal);
      if (!r.ok) return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: r.error };
    }

    const subjectInput = await waitForElement(
      () => {
        const s = dialog.querySelector('input[name="subjectbox"]');
        return s instanceof HTMLInputElement && isElementVisible(s) ? s : null;
      },
      6_000,
      signal,
    );
    const bodyEditor = await waitForElement(() => findGmailBodyEditor(dialog), 6_000, signal);
    if (!subjectInput || !bodyEditor) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'COMPOSE_FAILED',
        error: 'Could not locate Gmail Subject or Message Body fields.',
      };
    }

    subjectInput.focus({ preventScroll: true });
    setInputVal(subjectInput, payload.subject);
    await delayMs(140, signal);

    await populateGmailBody(bodyEditor, payload.bodyHtml, payload.bodyText, signal);
    await delayMs(250, signal);

    if (signal.aborted) {
      return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: 'Stopped by user.' };
    }

    if (payload.dryRunMode === 'save_draft') {
      await delayMs(1800, signal);
      const saveClose = dialog.querySelector(
        'img[aria-label="Save & close"], button[aria-label="Save & close"]',
      );
      if (saveClose instanceof HTMLElement) robustClick(saveClose);
      return { ok: true, mode: 'save_draft' };
    }

    const sendBtn = findGmailSendButton(dialog);
    if (!sendBtn) {
      return { ok: false, mode: 'off', code: 'SEND_FAILED', error: 'Could not find Gmail Send button.' };
    }
    robustClick(sendBtn);

    const dismissed = await waitUntil(
      () => {
        if (detectGmailRateLimitAlert()) return true;
        return !document.body.contains(dialog) || !isElementVisible(dialog);
      },
      15_000,
      signal,
    );

    const postAlert = detectGmailRateLimitAlert();
    if (postAlert) {
      return { ok: false, mode: 'off', code: 'RATE_LIMITED', error: postAlert };
    }
    if (!dismissed) {
      return {
        ok: false,
        mode: 'off',
        code: 'SEND_FAILED',
        error: 'Clicked Gmail Send, but the compose window remained open.',
      };
    }

    return { ok: true, mode: 'off' };
  } finally {
    if (activeGmailController === controller) {
      activeGmailController = null;
    }
  }
}
