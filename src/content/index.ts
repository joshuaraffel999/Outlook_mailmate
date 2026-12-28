import browser from 'webextension-polyfill';
import type { ContentAccountInfo, MailProvider, SendEmailPayload } from '../shared/types';
import { isChromeBuild } from '../shared/platform';
import { detectOutlookAccount } from './outlookAccount';
import { abortActiveOutlookSend, sendEmailInOutlookTab } from './outlookAutomation';
import { abortActiveGmailSend, detectGmailAccount, sendEmailInGmailTab } from './providers/gmail';
import { abortActiveZohoSend, detectZohoAccount, sendEmailInZohoTab } from './providers/zoho';

function detectCurrentProvider(): MailProvider | null {
  const host = window.location.hostname.toLowerCase();
  if (isChromeBuild()) {
    if (host.includes('mail.google.com')) return 'gmail';
    if (host.includes('zoho.')) return 'zoho';
    return null;
  }
  if (
    host.includes('outlook.live.com') ||
    host.includes('outlook.office.com') ||
    host.includes('outlook.office365.com') ||
    host.includes('outlook.cloud.microsoft')
  ) {
    return 'outlook';
  }
  return null;
}

/**
 * Prevents cross-frame races and enforces build-target separation:
 * - Chrome build: Gmail (top frame only) & Zoho Mail (mail.zoho.* iframe or standalone workplace).
 * - Firefox build: Outlook Web only (top frame only).
 */
function shouldThisFrameHandleMessages(): boolean {
  const host = window.location.hostname.toLowerCase();
  const provider = detectCurrentProvider();
  if (!provider) return false;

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
  if (provider === 'outlook') return { ...detectOutlookAccount(), provider: 'outlook' };
  return { loggedIn: false, origin: window.location.origin };
}

function sendEmailForCurrentSite(payload: SendEmailPayload) {
  const provider = detectCurrentProvider();
  if (provider === 'gmail') return sendEmailInGmailTab(payload);
  if (provider === 'zoho') return sendEmailInZohoTab(payload);
  if (provider === 'outlook') return sendEmailInOutlookTab(payload);
  return Promise.resolve({
    ok: false,
    mode: payload.dryRunMode,
    code: 'UI_NOT_READY' as const,
    error: 'Unsupported mail provider for this browser build.',
  });
}

function abortActiveSendForCurrentSite(): void {
  if (isChromeBuild()) {
    abortActiveGmailSend();
    abortActiveZohoSend();
  } else {
    abortActiveOutlookSend();
  }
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
