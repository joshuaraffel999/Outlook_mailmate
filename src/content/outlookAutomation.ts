import type { ContentSendResult, SendEmailPayload } from '../shared/types';
import { isPlaceholderEmail } from '../shared/platform';
import { detectOutlookAccount } from './outlookAccount';
import { OutlookSelectors, delayMs, waitForElement, waitUntil } from './outlookSelectors';

function robustClick(el: HTMLElement): void {
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  } catch {
    // PointerEvent may not exist in jsdom
  }
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.click();
}

function setReactInputValue(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(
    new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: value, inputType: 'insertText' }),
  );
  input.dispatchEvent(
    new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }),
  );
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function placeCaretAtEnd(el: HTMLElement): void {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // ignore selection error in headless/background environments
  }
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

function recipientRowContainsEmail(field: HTMLElement, email: string): boolean {
  const lower = email.toLowerCase();

  // Check field itself (input value or textContent)
  if (field instanceof HTMLInputElement && field.value.toLowerCase().includes(lower)) {
    return true;
  }
  if ((field.textContent ?? '').toLowerCase().includes(lower)) {
    return true;
  }

  // Walk up to the recipient row container (e.g. To/Cc/Bcc well holding resolved persona pills)
  let container: HTMLElement | null = field.parentElement;
  for (let depth = 0; depth < 4 && container; depth++) {
    const text = (container.textContent ?? '').toLowerCase();
    if (text.includes(lower)) return true;

    const pillNodes = container.querySelectorAll('[aria-label], [title], [data-email]');
    for (const node of Array.from(pillNodes)) {
      const attrCombined = `${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('title') ?? ''} ${node.getAttribute('data-email') ?? ''}`.toLowerCase();
      if (attrCombined.includes(lower)) return true;
    }
    container = container.parentElement;
  }
  return false;
}

/**
 * Inserts email addresses into Outlook Web's PeoplePicker (To / Cc / Bcc) using
 * multiple background-tab-safe strategies (synthetic paste, execCommand insertText,
 * React setter / Range insertion) and commits each into a resolved recipient pill.
 */
let activeSendController: AbortController | null = null;

export function abortActiveOutlookSend(): void {
  if (activeSendController) {
    activeSendController.abort();
    activeSendController = null;
  }
}

async function addRecipientsToField(
  fieldGetter: () => HTMLElement | null,
  emails: string[],
  fieldLabel: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; error?: string }> {
  for (const rawEmail of emails) {
    if (signal?.aborted) return { ok: false, error: 'Aborted by user.' };
    const email = rawEmail.trim();
    if (!email) continue;

    const field = fieldGetter();
    if (!field) {
      return { ok: false, error: `Lost reference to "${fieldLabel}" field while entering ${email}.` };
    }

    // Never call window.focus(); element.focus({ preventScroll: true }) stays within background tab
    field.focus({ preventScroll: true });

    if (field instanceof HTMLInputElement) {
      setReactInputValue(field, email);
    } else {
      placeCaretAtEnd(field);

      // Strategy A: Synthetic ClipboardEvent('paste') with isolated DataTransfer (never touches OS clipboard)
      let inserted = false;
      try {
        if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
          const dt = new DataTransfer();
          dt.setData('text/plain', email);
          const pasteEvt = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
          field.dispatchEvent(pasteEvt);
          await delayMs(160, signal);
          if (recipientRowContainsEmail(field, email)) {
            inserted = true;
          }
        }
      } catch {
        // Fallback below
      }

      // Strategy B: document.execCommand('insertText') — triggers genuine Firefox beforeinput+input on React/RoosterJS
      if (!inserted && !signal?.aborted) {
        try {
          field.focus({ preventScroll: true });
          placeCaretAtEnd(field);
          if (typeof document.execCommand === 'function') {
            document.execCommand('insertText', false, email);
            await delayMs(140, signal);
            if (recipientRowContainsEmail(field, email)) {
              inserted = true;
            }
          }
        } catch {
          // Fallback below
        }
      }

      // Strategy C: Direct text node + beforeinput/input events
      if (!inserted && !signal?.aborted) {
        field.focus({ preventScroll: true });
        const beforeEvt = new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data: email,
          inputType: 'insertText',
        });
        field.dispatchEvent(beforeEvt);
        if (!recipientRowContainsEmail(field, email)) {
          field.appendChild(document.createTextNode(email));
        }
        field.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            data: email,
            inputType: 'insertText',
          }),
        );
        await delayMs(140, signal);
      }
    }

    if (signal?.aborted) return { ok: false, error: 'Aborted by user.' };
    await delayMs(180, signal);

    // If Outlook popped up an autocomplete suggestion ("Use this address: ..."), click it first
    const suggestion = OutlookSelectors.findAutocompleteOptionForEmail(email);
    if (suggestion) {
      robustClick(suggestion);
      await delayMs(200, signal);
    } else {
      // Commit recipient pill via Enter
      dispatchKey(field, 'Enter', 'Enter', 13);
      await delayMs(200, signal);

      // If the raw email is still sitting uncommitted inside the textbox, try Tab & Semicolon
      const stillRawText =
        field instanceof HTMLInputElement
          ? field.value.trim().toLowerCase() === email.toLowerCase()
          : (field.textContent ?? '').trim().toLowerCase() === email.toLowerCase();

      if (stillRawText && !signal?.aborted) {
        dispatchKey(field, ';', 'Semicolon', 186);
        await delayMs(140, signal);
        dispatchKey(field, 'Enter', 'Enter', 13);
        await delayMs(140, signal);
        dispatchKey(field, 'Tab', 'Tab', 9);
        await delayMs(160, signal);
      }
    }

    if (signal?.aborted) return { ok: false, error: 'Aborted by user.' };

    // Final verification: ensure the email is actually present in the recipient well
    const refreshedField = fieldGetter() ?? field;
    if (!recipientRowContainsEmail(refreshedField, email)) {
      return {
        ok: false,
        error: `Could not verify recipient "${email}" in Outlook's "${fieldLabel}" field.`,
      };
    }
  }

  return { ok: true };
}

async function populateBodyEditor(
  editor: HTMLElement,
  bodyHtml: string,
  bodyText: string,
): Promise<void> {
  editor.focus({ preventScroll: true });
  placeCaretAtEnd(editor);

  // Strategy 1: Synthetic ClipboardEvent with isolated DataTransfer (never touches OS clipboard)
  let populated = false;
  try {
    if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
      const dt = new DataTransfer();
      dt.setData('text/html', bodyHtml);
      dt.setData('text/plain', bodyText);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      editor.dispatchEvent(pasteEvent);
      await delayMs(180);
      const currentText = (editor.textContent ?? '').trim();
      if (currentText.length >= Math.min(10, bodyText.trim().length)) {
        populated = true;
      }
    }
  } catch {
    // Fallback below
  }

  // Strategy 2: Direct DOM injection + synthetic InputEvent so RoosterJS/React registers the content
  if (!populated) {
    // Preserve any existing Outlook signature container if present, insert above it
    const signatureNode = editor.querySelector('#Signature, [id^="Signature"]');
    const wrapper = document.createElement('div');
    wrapper.innerHTML = bodyHtml;

    if (signatureNode && signatureNode.parentElement === editor) {
      editor.insertBefore(wrapper, signatureNode);
    } else {
      editor.innerHTML = bodyHtml;
    }

    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertFromPaste',
        data: bodyText,
      }),
    );
    await delayMs(150);
  }
}

/**
 * Ensures the "New mail" button is reachable (switching back to the Home ribbon tab
 * if Outlook currently has the Message/View/Help ribbon open) and opens a fresh compose pane.
 */
async function openFreshComposePane(signal?: AbortSignal): Promise<{
  ok: boolean;
  subjectInput?: HTMLInputElement;
  bodyEditor?: HTMLElement;
  error?: string;
  code?: ContentSendResult['code'];
}> {
  if (signal?.aborted) return { ok: false, code: 'COMPOSE_FAILED', error: 'Aborted.' };
  const prevSubject = OutlookSelectors.findSubjectInput();

  // 1. Try finding New mail immediately
  let newMailBtn = OutlookSelectors.findNewMailButton();

  // 2. If not found, Outlook's Ribbon may be on the "Message" / "View" / "Help" tab -> click "Home" tab!
  if (!newMailBtn && !signal?.aborted) {
    const homeTab = OutlookSelectors.findHomeRibbonTab();
    if (homeTab) {
      robustClick(homeTab);
      newMailBtn = await waitForElement(() => OutlookSelectors.findNewMailButton(), 4_000, signal);
    }
  }

  // 3. If still not found, ensure we are in the Mail module (not Calendar/People)
  if (!newMailBtn && !signal?.aborted) {
    const mailNav = OutlookSelectors.findMailNavButton();
    if (mailNav) {
      robustClick(mailNav);
      await delayMs(500, signal);
      const homeTab = OutlookSelectors.findHomeRibbonTab();
      if (homeTab) robustClick(homeTab);
      newMailBtn = await waitForElement(() => OutlookSelectors.findNewMailButton(), 5_000, signal);
    }
  }

  // 4. Final wait in case page is still hydrating
  if (!newMailBtn && !signal?.aborted) {
    newMailBtn = await waitForElement(() => OutlookSelectors.findNewMailButton(), 4_000, signal);
  }

  if (signal?.aborted) return { ok: false, code: 'COMPOSE_FAILED', error: 'Aborted.' };

  if (newMailBtn) {
    robustClick(newMailBtn);
  } else {
    // Last-resort fallback: Outlook's built-in "n" shortcut (when focus isn't inside an input)
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    dispatchKey(document.body, 'n', 'KeyN', 78);
  }

  // Wait for a fresh compose pane (different subject input or newly empty subject input)
  const subjectInput = await waitForElement(
    () => {
      const s = OutlookSelectors.findSubjectInput();
      if (!s) return null;
      if (prevSubject && s === prevSubject && s.value.trim().length > 0) {
        return null;
      }
      return s;
    },
    12_000,
    signal,
  );

  const bodyEditor = await waitForElement(() => OutlookSelectors.findBodyEditor(), 12_000, signal);

  if (!subjectInput || !bodyEditor) {
    return {
      ok: false,
      code: newMailBtn ? 'COMPOSE_FAILED' : 'UI_NOT_READY',
      error: newMailBtn
        ? 'Clicked "New mail", but the compose pane did not finish loading in Outlook Web.'
        : 'Could not find the "New mail" button in Outlook Web. Make sure the Home tab in Mail is open.',
    };
  }

  return { ok: true, subjectInput, bodyEditor };
}

export async function sendEmailInOutlookTab(
  payload: SendEmailPayload,
): Promise<ContentSendResult> {
  // Abort any prior lingering send operation in this tab
  abortActiveOutlookSend();
  const controller = new AbortController();
  activeSendController = controller;
  const { signal } = controller;

  try {
    // 1. Strict Pre-Send Account Verification Guard
    const account = detectOutlookAccount();
    if (!account.loggedIn) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'NOT_LOGGED_IN',
        error: 'Outlook session is not logged in. Please sign in and resume the campaign.',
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
        error: `Account safety check failed: tab is signed into "${account.email}" instead of "${payload.expectedEmail}".`,
      };
    }

    // 2. Check for existing Outlook rate-limit or verification alerts
    const preBanner = OutlookSelectors.detectRateLimitOrBlockBanner();
    if (preBanner) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'RATE_LIMITED',
        error: `Outlook alert detected: ${preBanner}`,
      };
    }

    // 3. Open fresh compose pane (handling Ribbon Home/Message tab automatically)
    const opened = await openFreshComposePane(signal);
    if (signal.aborted) {
      return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: 'Stopped by user.' };
    }
    if (!opened.ok || !opened.subjectInput || !opened.bodyEditor) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: opened.code ?? 'COMPOSE_FAILED',
        error: opened.error ?? 'Failed to open Outlook compose pane.',
      };
    }

    const { subjectInput, bodyEditor } = opened;

    // 4. Populate To / CC / BCC with pill verification
    if (payload.to.length > 0) {
      const toField = await waitForElement(() => OutlookSelectors.findToField(), 6_000, signal);
      if (!toField) {
        return {
          ok: false,
          mode: payload.dryRunMode,
          code: 'COMPOSE_FAILED',
          error: 'Could not locate the "To" recipient field in Outlook compose pane.',
        };
      }
      const toRes = await addRecipientsToField(
        () => OutlookSelectors.findToField(),
        payload.to,
        'To',
        signal,
      );
      if (!toRes.ok) {
        return {
          ok: false,
          mode: payload.dryRunMode,
          code: 'COMPOSE_FAILED',
          error: toRes.error,
        };
      }
    }

    if (payload.cc && payload.cc.length > 0) {
      let ccField = OutlookSelectors.findCcField();
      if (!ccField) {
        const ccToggle = OutlookSelectors.findCcToggleButton();
        if (ccToggle) robustClick(ccToggle);
        ccField = await waitForElement(() => OutlookSelectors.findCcField(), 4_000, signal);
      }
      if (!ccField) {
        return {
          ok: false,
          mode: payload.dryRunMode,
          code: 'COMPOSE_FAILED',
          error: 'Could not open or locate the "Cc" field.',
        };
      }
      const ccRes = await addRecipientsToField(
        () => OutlookSelectors.findCcField(),
        payload.cc,
        'Cc',
        signal,
      );
      if (!ccRes.ok) {
        return {
          ok: false,
          mode: payload.dryRunMode,
          code: 'COMPOSE_FAILED',
          error: ccRes.error,
        };
      }
    }

    if (payload.bcc && payload.bcc.length > 0) {
      let bccField = OutlookSelectors.findBccField();
      if (!bccField) {
        const bccToggle = OutlookSelectors.findBccToggleButton();
        if (bccToggle) robustClick(bccToggle);
        bccField = await waitForElement(() => OutlookSelectors.findBccField(), 4_000, signal);
      }
      if (!bccField) {
        return {
          ok: false,
          mode: payload.dryRunMode,
          code: 'COMPOSE_FAILED',
          error: 'Could not open or locate the "Bcc" field.',
        };
      }
      const bccRes = await addRecipientsToField(
        () => OutlookSelectors.findBccField(),
        payload.bcc,
        'Bcc',
        signal,
      );
      if (!bccRes.ok) {
        return {
          ok: false,
          mode: payload.dryRunMode,
          code: 'COMPOSE_FAILED',
          error: bccRes.error,
        };
      }
    }

    if (signal.aborted) {
      return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: 'Stopped by user.' };
    }

    // 5. Populate Subject
    subjectInput.focus({ preventScroll: true });
    setReactInputValue(subjectInput, payload.subject);
    await delayMs(150, signal);

    // 6. Populate Body
    await populateBodyEditor(bodyEditor, payload.bodyHtml, payload.bodyText);
    await delayMs(250, signal);

    if (signal.aborted) {
      return { ok: false, mode: payload.dryRunMode, code: 'COMPOSE_FAILED', error: 'Stopped by user.' };
    }

    // 7. Handle Draft-Only Mode vs Live Send
    if (payload.dryRunMode === 'save_draft') {
      bodyEditor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 's',
          code: 'KeyS',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      await delayMs(1800, signal);
      const homeTab = OutlookSelectors.findHomeRibbonTab();
      if (homeTab) robustClick(homeTab);
      return { ok: true, mode: 'save_draft' };
    }

    // Live Send
    const sendBtn = await waitForElement(() => OutlookSelectors.findSendButton(), 6_000, signal);
    if (!sendBtn) {
      return {
        ok: false,
        mode: 'off',
        code: 'SEND_FAILED',
        error: 'Could not find the "Send" button in Outlook Web.',
      };
    }

    robustClick(sendBtn);

    // Wait for compose pane to dismiss (or an alert banner to appear)
    const dismissed = await waitUntil(
      () => {
        const banner = OutlookSelectors.detectRateLimitOrBlockBanner();
        if (banner) return true;
        return !document.body.contains(subjectInput) || !OutlookSelectors.findSendButton();
      },
      15_000,
      signal,
    );

    const postBanner = OutlookSelectors.detectRateLimitOrBlockBanner();
    if (postBanner) {
      return {
        ok: false,
        mode: 'off',
        code: 'RATE_LIMITED',
        error: `Outlook reported an alert after Send: ${postBanner}`,
      };
    }

    if (!dismissed) {
      return {
        ok: false,
        mode: 'off',
        code: 'SEND_FAILED',
        error: 'Send button clicked, but compose pane stayed open (check recipients or Outlook UI).',
      };
    }

    return { ok: true, mode: 'off' };
  } finally {
    if (activeSendController === controller) {
      activeSendController = null;
    }
  }
}
