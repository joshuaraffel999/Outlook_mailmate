export function isElementVisible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0 || el.offsetParent !== null;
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

function findButtonByText(patterns: RegExp[], root: ParentNode = document): HTMLElement | null {
  const buttons = root.querySelectorAll('button, [role="button"]');
  for (const btn of Array.from(buttons)) {
    if (!isElementVisible(btn)) continue;
    const text = (btn.textContent ?? '').trim();
    const aria = (btn.getAttribute('aria-label') ?? '').trim();
    const title = (btn.getAttribute('title') ?? '').trim();
    for (const pat of patterns) {
      if (pat.test(text) || pat.test(aria) || pat.test(title)) {
        return btn;
      }
    }
  }
  return null;
}

export const OutlookSelectors = {
  findNewMailButton(): HTMLElement | null {
    return (
      queryFirstVisible([
        'button[aria-label="New mail"]',
        'button[aria-label^="New mail"]',
        'button[data-testid="NewMailButton"]',
        'button[aria-label="New message"]',
      ]) || findButtonByText([/^new mail$/i, /^new message$/i])
    );
  },

  findToField(): HTMLElement | null {
    return queryFirstVisible([
      'div[aria-label="To"][contenteditable="true"]',
      'div[role="textbox"][aria-label="To"]',
      'div[role="textbox"][aria-label^="To "]',
      'input[aria-label="To"]',
      'input[aria-label^="To "]',
      '[data-testid="ComposeTo"] [contenteditable="true"]',
      '[data-testid="ComposeTo"] input',
    ]);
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
    return queryFirstVisible([
      'div[aria-label="Cc"][contenteditable="true"]',
      'div[role="textbox"][aria-label="Cc"]',
      'div[role="textbox"][aria-label^="Cc "]',
      'input[aria-label="Cc"]',
      'input[aria-label^="Cc "]',
    ]);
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
    return queryFirstVisible([
      'div[aria-label="Bcc"][contenteditable="true"]',
      'div[role="textbox"][aria-label="Bcc"]',
      'div[role="textbox"][aria-label^="Bcc "]',
      'input[aria-label="Bcc"]',
      'input[aria-label^="Bcc "]',
    ]);
  },

  findSubjectInput(): HTMLInputElement | null {
    const el = queryFirstVisible([
      'input[aria-label="Add a subject"]',
      'input[aria-label="Subject"]',
      'input[placeholder="Add a subject"]',
      'input[placeholder="Subject"]',
      'input[maxlength="255"]',
    ]);
    return el instanceof HTMLInputElement ? el : null;
  },

  findBodyEditor(): HTMLElement | null {
    return queryFirstVisible([
      'div[aria-label="Message body"][contenteditable="true"]',
      'div[role="textbox"][aria-label*="Message body"]',
      'div[role="textbox"][aria-label*="message body"]',
      'div.editorParent [contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"][aria-multiline="true"]',
    ]);
  },

  findSendButton(): HTMLElement | null {
    return (
      queryFirstVisible([
        'button[aria-label="Send"]',
        'button[aria-label^="Send"]',
        'button[title^="Send"]',
        'button[data-testid="ComposeSendButton"]',
      ]) || findButtonByText([/^send$/i])
    );
  },

  detectRateLimitOrBlockBanner(): string | null {
    const alerts = document.querySelectorAll('[role="alert"], [role="dialog"], [aria-live="assertive"]');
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
      if (!isElementVisible(el)) continue;
      const text = (el.textContent ?? '').trim();
      if (!text || text.length > 500) continue;
      if (dangerPatterns.some((pat) => pat.test(text))) {
        return text.slice(0, 220);
      }
    }
    return null;
  },
};

/**
 * Background-tab-safe element waiter using MutationObserver (no requestAnimationFrame).
 */
export function waitForElement<T extends Element>(
  finder: () => T | null,
  timeoutMs = 12_000,
): Promise<T | null> {
  const immediate = finder();
  if (immediate) return Promise.resolve(immediate);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (el: T | null) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(el);
    };

    const observer = new MutationObserver(() => {
      const found = finder();
      if (found) finish(found);
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }

    const timer = window.setTimeout(() => {
      finish(finder());
    }, timeoutMs);
  });
}

/**
 * Waits until a predicate becomes true using MutationObserver + safety timeout.
 */
export function waitUntil(
  predicate: () => boolean,
  timeoutMs = 15_000,
): Promise<boolean> {
  if (predicate()) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      resolve(ok);
    };

    const observer = new MutationObserver(() => {
      if (predicate()) finish(true);
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }

    const timer = window.setTimeout(() => {
      finish(predicate());
    }, timeoutMs);
  });
}

export function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
