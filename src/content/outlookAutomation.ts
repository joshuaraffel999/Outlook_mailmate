import type { ContentSendResult, SendEmailPayload } from '../shared/types';
import { detectOutlookAccount } from './outlookAccount';
import { OutlookSelectors, delayMs, waitForElement, waitUntil } from './outlookSelectors';

function setReactInputValue(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

async function addRecipientsToField(field: HTMLElement, emails: string[]): Promise<void> {
  for (const rawEmail of emails) {
    const email = rawEmail.trim();
    if (!email) continue;

    // Never call window.focus(); element.focus({ preventScroll: true }) stays within background tab
    field.focus({ preventScroll: true });

    if (field instanceof HTMLInputElement) {
      setReactInputValue(field, email);
    } else {
      // Contenteditable recipient well
      field.textContent = email;
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, data: email, inputType: 'insertText' }),
      );
    }

    await delayMs(120);

    // Commit recipient pill with Enter
    const enterInit: KeyboardEventInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    field.dispatchEvent(new KeyboardEvent('keydown', enterInit));
    field.dispatchEvent(new KeyboardEvent('keypress', enterInit));
    field.dispatchEvent(new KeyboardEvent('keyup', enterInit));

    await delayMs(180);
  }
}

async function populateBodyEditor(
  editor: HTMLElement,
  bodyHtml: string,
  bodyText: string,
): Promise<void> {
  editor.focus({ preventScroll: true });

  // Strategy 1: Synthetic ClipboardEvent with isolated DataTransfer (never touches system clipboard)
  let populated = false;
  try {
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

export async function sendEmailInOutlookTab(
  payload: SendEmailPayload,
): Promise<ContentSendResult> {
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
  if (
    payload.expectedEmail &&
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

  // 3. Open compose pane via "New mail" button
  const newMailBtn = await waitForElement(() => OutlookSelectors.findNewMailButton(), 10_000);
  if (!newMailBtn) {
    return {
      ok: false,
      mode: payload.dryRunMode,
      code: 'UI_NOT_READY',
      error: 'Could not find the "New mail" button in Outlook Web. Ensure the Mail view is open.',
    };
  }

  newMailBtn.click();

  // Wait for Subject + Body editor to mount using MutationObserver
  const subjectInput = await waitForElement(() => OutlookSelectors.findSubjectInput(), 12_000);
  const bodyEditor = await waitForElement(() => OutlookSelectors.findBodyEditor(), 12_000);

  if (!subjectInput || !bodyEditor) {
    return {
      ok: false,
      mode: payload.dryRunMode,
      code: 'COMPOSE_FAILED',
      error: 'Compose pane did not finish loading in the background Outlook tab.',
    };
  }

  // 4. Populate To / CC / BCC
  if (payload.to.length > 0) {
    const toField = await waitForElement(() => OutlookSelectors.findToField(), 6_000);
    if (!toField) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'COMPOSE_FAILED',
        error: 'Could not locate the "To" recipient field in Outlook compose pane.',
      };
    }
    await addRecipientsToField(toField, payload.to);
  }

  if (payload.cc && payload.cc.length > 0) {
    let ccField = OutlookSelectors.findCcField();
    if (!ccField) {
      const ccToggle = OutlookSelectors.findCcToggleButton();
      ccToggle?.click();
      ccField = await waitForElement(() => OutlookSelectors.findCcField(), 4_000);
    }
    if (!ccField) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'COMPOSE_FAILED',
        error: 'Could not open or locate the "Cc" field.',
      };
    }
    await addRecipientsToField(ccField, payload.cc);
  }

  if (payload.bcc && payload.bcc.length > 0) {
    let bccField = OutlookSelectors.findBccField();
    if (!bccField) {
      const bccToggle = OutlookSelectors.findBccToggleButton();
      bccToggle?.click();
      bccField = await waitForElement(() => OutlookSelectors.findBccField(), 4_000);
    }
    if (!bccField) {
      return {
        ok: false,
        mode: payload.dryRunMode,
        code: 'COMPOSE_FAILED',
        error: 'Could not open or locate the "Bcc" field.',
      };
    }
    await addRecipientsToField(bccField, payload.bcc);
  }

  // 5. Populate Subject
  subjectInput.focus({ preventScroll: true });
  setReactInputValue(subjectInput, payload.subject);
  await delayMs(150);

  // 6. Populate Body
  await populateBodyEditor(bodyEditor, payload.bodyHtml, payload.bodyText);
  await delayMs(250);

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
    await delayMs(1800);
    return { ok: true, mode: 'save_draft' };
  }

  // Live Send
  const sendBtn = await waitForElement(() => OutlookSelectors.findSendButton(), 6_000);
  if (!sendBtn) {
    return {
      ok: false,
      mode: 'off',
      code: 'SEND_FAILED',
      error: 'Could not find the "Send" button in Outlook Web.',
    };
  }

  sendBtn.click();

  // Wait for compose pane to dismiss (or an alert banner to appear)
  const dismissed = await waitUntil(() => {
    const banner = OutlookSelectors.detectRateLimitOrBlockBanner();
    if (banner) return true;
    return !document.body.contains(subjectInput) || !OutlookSelectors.findSendButton();
  }, 15_000);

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
}
