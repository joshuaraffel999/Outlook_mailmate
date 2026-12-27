export function isElementVisible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  // Fast path before expensive getComputedStyle / getBoundingClientRect reflows
  if (el.hidden || el.style.display === 'none' || el.style.visibility === 'hidden') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0 && el.offsetParent === null && el.getClientRects().length === 0) {
    return false;
  }
  const style = window.getComputedStyle(el);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}

function queryFirstVisible(selectors: string[], root: ParentNode = document): HTMLElement | null {
  for (const sel of selectors) {
    try {
      const nodes = root.querySelectorAll(sel);
      for (const n of Array.from(nodes)) {
        if (isElementVisible(n)) return n;
      }
    } catch {
      // Skip unsupported selector
    }
  }
  return null;
}

function isDropdownChevronButton(el: HTMLElement): boolean {
  const aria = (el.getAttribute('aria-label') ?? '').toLowerCase();
  const title = (el.getAttribute('title') ?? '').toLowerCase();
  const text = (el.textContent ?? '').trim().toLowerCase();
  if (
    /dropdown|more options|schedule send|menu|chevron|split|arrow|other/i.test(aria) ||
    /dropdown|more options|schedule send/i.test(title)
  ) {
    return true;
  }
  if (el.getAttribute('aria-haspopup') === 'menu' && text.length === 0) {
    return true;
  }
  return false;
}

function findButtonByText(
  patterns: RegExp[],
  root: ParentNode = document,
  excludeDropdown = true,
): HTMLElement | null {
  const buttons = root.querySelectorAll('button, [role="button"], [role="menuitem"]');
  for (const btn of Array.from(buttons)) {
    if (!(btn instanceof HTMLElement)) continue;
    // Check text/aria BEFORE calling expensive visibility layout checks!
    const text = (btn.textContent ?? '').replace(/\s+/g, ' ').trim();
    const aria = (btn.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
    const title = (btn.getAttribute('title') ?? '').replace(/\s+/g, ' ').trim();
    let matched = false;
    for (const pat of patterns) {
      if (pat.test(text) || pat.test(aria) || pat.test(title)) {
        matched = true;
        break;
      }
    }
    if (!matched) continue;
    if (excludeDropdown && isDropdownChevronButton(btn)) continue;
    if (isElementVisible(btn)) return btn;
  }
  return null;
}

/**
 * Finds the editable recipient input (contenteditable div or input) inside a To/Cc/Bcc row
 * by locating the matching field label button ("To", "Cc", "Bcc") and walking up to its row container.
 */
function findRecipientInputByLabelButton(labelWord: 'To' | 'Cc' | 'Bcc'): HTMLElement | null {
  const exactRe = new RegExp(`^${labelWord}$`, 'i');
  // Restricted strictly to interactive buttons/labels (never scanning all spans/divs in the page!)
  const labelButtons = document.querySelectorAll('button, [role="button"], label');

  for (const el of Array.from(labelButtons)) {
    if (!(el instanceof HTMLElement)) continue;
    const text = (el.textContent ?? '').trim();
    const aria = (el.getAttribute('aria-label') ?? '').trim();
    if (!exactRe.test(text) && !exactRe.test(aria)) continue;
    if (!isElementVisible(el)) continue;

    let parent: HTMLElement | null = el.parentElement;
    for (let depth = 0; depth < 4 && parent; depth++) {
      const editable = queryFirstVisible(
        [
          '[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"].EditorClass',
          'div[contenteditable="true"]',
          'input[role="combobox"]',
          'input[type="text"]',
          'input:not([type])',
        ],
        parent,
      );
      if (editable && editable !== el) {
        const edAria = (editable.getAttribute('aria-label') ?? '').toLowerCase();
        if (!edAria.includes('message body') && !edAria.includes('subject')) {
          return editable;
        }
      }
      parent = parent.parentElement;
    }
  }

  return null;
}

function unwrapEditable(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  if (
    el instanceof HTMLInputElement ||
    el.isContentEditable ||
    el.getAttribute('contenteditable') === 'true'
  ) {
    return el;
  }
  const inner = queryFirstVisible(
    ['[contenteditable="true"]', 'input[type="text"]', 'input:not([type])'],
    el,
  );
  return inner ?? el;
}

export const OutlookSelectors = {
  findHomeRibbonTab(): HTMLElement | null {
    const tabs = document.querySelectorAll(
      '[role="tab"], button[name="Home"], button[aria-label="Home"]',
    );
    for (const t of Array.from(tabs)) {
      if (!(t instanceof HTMLElement)) continue;
      const text = (t.textContent ?? '').trim();
      const aria = (t.getAttribute('aria-label') ?? '').trim();
      if ((/^home$/i.test(text) || /^home$/i.test(aria)) && isElementVisible(t)) {
        return t;
      }
    }
    return null;
  },

  findMailNavButton(): HTMLElement | null {
    return queryFirstVisible([
      'button[aria-label="Mail"]',
      'a[aria-label="Mail"]',
      'button[title="Mail"]',
      '[data-testid="MailNavButton"]',
    ]);
  },

  findNewMailButton(): HTMLElement | null {
    // 1. Direct primary button selectors (excluding split-button dropdown chevrons)
    const directSelectors = [
      'button[data-testid="NewMailButton"]',
      'button[aria-label="New mail"]',
      'button[aria-label="New message"]',
      'button[aria-label="New email"]',
      'button[aria-label^="New mail"]',
      'button[title^="New mail"]',
      'button[title*="Create a new email"]',
      'button[title*="New mail"]',
      '[role="button"][aria-label="New mail"]',
      '[role="menuitem"][aria-label="New mail"]',
    ];
    for (const sel of directSelectors) {
      try {
        const nodes = document.querySelectorAll(sel);
        for (const n of Array.from(nodes)) {
          if (n instanceof HTMLElement && !isDropdownChevronButton(n) && isElementVisible(n)) {
            return n;
          }
        }
      } catch {
        // skip
      }
    }

    // 2. Button/menuitem text match (also matches Fluent UI SplitButton inner <span>New mail</span> via btn.textContent!)
    return findButtonByText(
      [/^new\s+(mail|message|email)(\s*\(n\))?$/i, /\bnew\s+(mail|message|email)\b/i],
      document,
      true,
    );
  },

  findToField(): HTMLElement | null {
    const direct = queryFirstVisible([
      'div[aria-label="To"][contenteditable="true"]',
      'div[role="textbox"][aria-label="To"]',
      'div[role="textbox"][aria-label^="To,"]',
      'div[role="textbox"][aria-label^="To "]',
      'div[contenteditable="true"][aria-label*="To"]',
      'input[aria-label="To"]',
      'input[aria-label^="To "]',
      'input[role="combobox"][aria-label*="To"]',
      '[data-testid="ComposeTo"] [contenteditable="true"]',
      '[data-testid="ComposeTo"] input',
    ]);
    if (direct) return unwrapEditable(direct);
    return unwrapEditable(findRecipientInputByLabelButton('To'));
  },

  findCcToggleButton(): HTMLElement | null {
    return (
      queryFirstVisible([
        'button[aria-label="Cc"]',
        'button[aria-label="Show Cc"]',
        'button[title="Cc"]',
      ]) || findButtonByText([/^cc$/i])
    );
  },

  findCcField(): HTMLElement | null {
    const direct = queryFirstVisible([
      'div[aria-label="Cc"][contenteditable="true"]',
      'div[role="textbox"][aria-label="Cc"]',
      'div[role="textbox"][aria-label^="Cc,"]',
      'div[role="textbox"][aria-label^="Cc "]',
      'input[aria-label="Cc"]',
      'input[aria-label^="Cc "]',
      '[data-testid="ComposeCc"] [contenteditable="true"]',
      '[data-testid="ComposeCc"] input',
    ]);
    if (direct) return unwrapEditable(direct);
    return unwrapEditable(findRecipientInputByLabelButton('Cc'));
  },

  findBccToggleButton(): HTMLElement | null {
    return (
      queryFirstVisible([
        'button[aria-label="Bcc"]',
        'button[aria-label="Show Bcc"]',
        'button[title="Bcc"]',
      ]) || findButtonByText([/^bcc$/i])
    );
  },

  findBccField(): HTMLElement | null {
    const direct = queryFirstVisible([
      'div[aria-label="Bcc"][contenteditable="true"]',
      'div[role="textbox"][aria-label="Bcc"]',
      'div[role="textbox"][aria-label^="Bcc,"]',
      'div[role="textbox"][aria-label^="Bcc "]',
      'input[aria-label="Bcc"]',
      'input[aria-label^="Bcc "]',
      '[data-testid="ComposeBcc"] [contenteditable="true"]',
      '[data-testid="ComposeBcc"] input',
    ]);
    if (direct) return unwrapEditable(direct);
    return unwrapEditable(findRecipientInputByLabelButton('Bcc'));
  },

  findSubjectInput(): HTMLInputElement | null {
    const el = queryFirstVisible([
      'input[aria-label="Add a subject"]',
      'input[aria-label="Subject"]',
      'input[placeholder="Add a subject"]',
      'input[placeholder="Subject"]',
      'input[aria-label*="subject" i]',
      'input[maxlength="255"]',
    ]);
    return el instanceof HTMLInputElement ? el : null;
  },

  findBodyEditor(): HTMLElement | null {
    return queryFirstVisible([
      'div[aria-label="Message body"][contenteditable="true"]',
      'div[role="textbox"][aria-label*="Message body" i]',
      'div[aria-label*="Message body" i][contenteditable="true"]',
      'div.editorParent [contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"][aria-multiline="true"]',
    ]);
  },

  findSendButton(): HTMLElement | null {
    const directSelectors = [
      'button[data-testid="ComposeSendButton"]',
      'button[aria-label="Send"]',
      'button[title="Send"]',
      'button[title^="Send (" i]',
      'button[aria-label^="Send" i]',
    ];
    for (const sel of directSelectors) {
      try {
        const nodes = document.querySelectorAll(sel);
        for (const n of Array.from(nodes)) {
          if (n instanceof HTMLElement && !isDropdownChevronButton(n) && isElementVisible(n)) {
            return n;
          }
        }
      } catch {
        // skip
      }
    }
    return findButtonByText([/^send$/i], document, true);
  },

  findAutocompleteOptionForEmail(email: string): HTMLElement | null {
    const lower = email.toLowerCase();
    const options = document.querySelectorAll(
      '[role="option"], [role="listbox"] button, [role="listbox"] [role="menuitem"]',
    );
    for (const opt of Array.from(options)) {
      if (!(opt instanceof HTMLElement)) continue;
      const combined = `${opt.textContent ?? ''} ${opt.getAttribute('aria-label') ?? ''} ${opt.getAttribute('title') ?? ''}`.toLowerCase();
      if ((combined.includes(lower) || combined.includes('use this address')) && isElementVisible(opt)) {
        return opt;
      }
    }
    return null;
  },

  detectRateLimitOrBlockBanner(): string | null {
    const alerts = document.querySelectorAll(
      '[role="alert"], [role="dialog"], [aria-live="assertive"]',
    );
    const dangerPatterns = [
      /daily message limit/i,
      /limit.*exceeded/i,
      /too many messages/i,
      /verify your account/i,
      /unusual activity/i,
      /prove you('re| are) human/i,
      /captcha/i,
      /blocked from sending/i,
      /sign in again/i,
      /session.*expired/i,
    ];
    for (const el of Array.from(alerts)) {
      if (!(el instanceof HTMLElement)) continue;
      const text = (el.textContent ?? '').trim();
      if (!text || text.length > 500) continue;
      if (dangerPatterns.some((pat) => pat.test(text)) && isElementVisible(el)) {
        return text.slice(0, 220);
      }
    }
    return null;
  },
};

/**
 * Low-CPU, background-tab-safe element waiter:
 * - Throttles MutationObserver callbacks (at most every 180ms)
 * - Observes childList only (never attributes across the whole DOM!)
 * - Supports AbortSignal so Pause/Stop immediately cleans up observers & timers.
 */
export function waitForElement<T extends Element>(
  finder: () => T | null,
  timeoutMs = 12_000,
  signal?: AbortSignal,
): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const immediate = finder();
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let settled = false;
    let checkScheduled = false;

    const finish = (el: T | null) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timeoutTimer);
      clearInterval(fallbackPoll);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(el);
    };

    const onAbort = () => finish(null);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const runCheck = () => {
      checkScheduled = false;
      if (settled || signal?.aborted) return;
      const found = finder();
      if (found) finish(found);
    };

    const observer = new MutationObserver(() => {
      if (settled || checkScheduled) return;
      checkScheduled = true;
      window.setTimeout(runCheck, 160);
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    // Light fallback check for attribute-only visibility changes (e.g. display:none -> block)
    const fallbackPoll = window.setInterval(runCheck, 450);
    const timeoutTimer = window.setTimeout(() => finish(finder()), timeoutMs);
  });
}

/**
 * Low-CPU predicate waiter with AbortSignal support.
 */
export function waitUntil(
  predicate: () => boolean,
  timeoutMs = 15_000,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (predicate()) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    let checkScheduled = false;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timeoutTimer);
      clearInterval(fallbackPoll);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(ok);
    };

    const onAbort = () => finish(false);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const runCheck = () => {
      checkScheduled = false;
      if (settled || signal?.aborted) return;
      if (predicate()) finish(true);
    };

    const observer = new MutationObserver(() => {
      if (settled || checkScheduled) return;
      checkScheduled = true;
      window.setTimeout(runCheck, 180);
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    const fallbackPoll = window.setInterval(runCheck, 450);
    const timeoutTimer = window.setTimeout(() => finish(predicate()), timeoutMs);
  });
}

export function delayMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}
