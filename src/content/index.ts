import browser from 'webextension-polyfill';
import type { ContentAccountInfo, MailProvider, SendEmailPayload } from '../shared/types';
import { detectOutlookAccount } from './outlookAccount';
import { abortActiveOutlookSend, sendEmailInOutlookTab } from './outlookAutomation';
import { abortActiveGmailSend, detectGmailAccount, sendEmailInGmailTab } from './providers/gmail';
import { abortActiveZohoSend, detectZohoAccount, sendEmailInZohoTab } from './providers/zoho';

function detectCurrentProvider(): MailProvider {
  const host = window.location.hostname.toLowerCase();
  if (host.includes('mail.google.com')) return 'gmail';
  if (host.includes('zoho.')) return 'zoho';
  return 'outlook';
}

/**
 * Prevents cross-frame races when all_frames: true is enabled for Zoho Workplace:
 * - Gmail & Outlook only respond in the top frame (ignore internal sandbox/chat iframes).
 * - Zoho Workplace outer wrapper (workplace.zoho.*) stays silent when it embeds a child
 *   mail.zoho.* iframe so ONLY the actual Mail iframe handles DETECT_ACCOUNT & SEND_EMAIL.
 */
function shouldThisFrameHandleMessages(): boolean {
  const host = window.location.hostname.toLowerCase();
  const provider = detectCurrentProvider();

  if (provider === 'gmail' || provider === 'outlook') {
    return window === window.top;
  }

  // Zoho Workplace outer shell wrapping an embedded mail.zoho.* iframe -> defer to child iframe!
  if (host.startsWith('workplace.zoho.')) {
    const hasEmbeddedMailFrame = Boolean(
      document.querySelector('iframe[src*="mail.zoho."], iframe[id*="mail" i]'),
    );
    if (hasEmbeddedMailFrame) {
      return false;
    }
  }

  // Only handle inside mail.zoho.* (top or iframe) or standalone workplace without child mail iframe
  return /^(mail|workplace)\.zoho\./i.test(host);
}

function detectAccountForCurrentSite(): ContentAccountInfo {
  const provider = detectCurrentProvider();
  if (provider === 'gmail') return detectGmailAccount();
  if (provider === 'zoho') return detectZohoAccount();
  return { ...detectOutlookAccount(), provider: 'outlook' };
}

function sendEmailForCurrentSite(payload: SendEmailPayload) {
  const provider = detectCurrentProvider();
  if (provider === 'gmail') return sendEmailInGmailTab(payload);
  if (provider === 'zoho') return sendEmailInZohoTab(payload);
  return sendEmailInOutlookTab(payload);
}

function abortActiveSendForCurrentSite(): void {
  abortActiveOutlookSend();
  abortActiveGmailSend();
  abortActiveZohoSend();
}

let keepaliveActive = false;
let keepalivePort: browser.Runtime.Port | null = null;
let keepaliveTimer: number | null = null;
let reconnectTimer: number | null = null;

function openKeepalivePort(): void {
  if (!keepaliveActive || keepalivePort) return;
  try {
    keepalivePort = browser.runtime.connect({ name: 'outlook-keepalive' });
    keepalivePort.onDisconnect.addListener(() => {
      keepalivePort = null;
      if (keepaliveTimer !== null) {
        window.clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
      // Chrome MV3 recycles runtime ports after ~5 minutes — reconnect cleanly while active!
      if (keepaliveActive) {
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          openKeepalivePort();
        }, 500);
      }
    });
    keepaliveTimer = window.setInterval(() => {
      try {
        keepalivePort?.postMessage({ type: 'HEARTBEAT', ts: Date.now() });
      } catch {
        // onDisconnect will handle reconnect if still active
      }
    }, 20_000);
  } catch {
    keepalivePort = null;
  }
}

function setKeepalive(active: boolean): void {
  keepaliveActive = active;
  if (active) {
    openKeepalivePort();
  } else {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (keepaliveTimer !== null) {
      window.clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    try {
      keepalivePort?.disconnect();
    } catch {
      // ignore
    }
    keepalivePort = null;
  }
}

const globalScope = globalThis as { __MAILMATE_CONTENT_LOADED__?: boolean };
if (!globalScope.__MAILMATE_CONTENT_LOADED__) {
  globalScope.__MAILMATE_CONTENT_LOADED__ = true;

  browser.runtime.onMessage.addListener((message: unknown) => {
    const msg = message as { type?: string; payload?: SendEmailPayload; active?: boolean };
    if (!msg || typeof msg.type !== 'string') return undefined;
    if (!shouldThisFrameHandleMessages()) return undefined;

    if (msg.type === 'PING') {
      return Promise.resolve({ ok: true, provider: detectCurrentProvider(), ts: Date.now() });
    }

    if (msg.type === 'DETECT_ACCOUNT') {
      return Promise.resolve(detectAccountForCurrentSite());
    }

    if (msg.type === 'SET_KEEPALIVE') {
      setKeepalive(Boolean(msg.active));
      return Promise.resolve({ ok: true });
    }

    if (msg.type === 'ABORT_SEND') {
      abortActiveSendForCurrentSite();
      return Promise.resolve({ ok: true });
    }

    if (msg.type === 'SEND_EMAIL' && msg.payload) {
      return sendEmailForCurrentSite(msg.payload);
    }

    return undefined;
  });
}
