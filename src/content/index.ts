import browser from 'webextension-polyfill';
import type { SendEmailPayload } from '../shared/types';
import { detectOutlookAccount } from './outlookAccount';
import { abortActiveOutlookSend, sendEmailInOutlookTab } from './outlookAutomation';

let keepalivePort: browser.Runtime.Port | null = null;
let keepaliveTimer: number | null = null;

function setKeepalive(active: boolean): void {
  if (active) {
    if (keepalivePort) return;
    try {
      keepalivePort = browser.runtime.connect({ name: 'outlook-keepalive' });
      keepalivePort.onDisconnect.addListener(() => {
        keepalivePort = null;
        if (keepaliveTimer !== null) {
          window.clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
      });
      keepaliveTimer = window.setInterval(() => {
        try {
          keepalivePort?.postMessage({ type: 'HEARTBEAT', ts: Date.now() });
        } catch {
          setKeepalive(false);
        }
      }, 20_000);
    } catch {
      keepalivePort = null;
    }
  } else {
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

browser.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as { type?: string; payload?: SendEmailPayload; active?: boolean };
  if (!msg || typeof msg.type !== 'string') return undefined;

  if (msg.type === 'PING') {
    return Promise.resolve({ ok: true, ts: Date.now() });
  }

  if (msg.type === 'DETECT_ACCOUNT') {
    return Promise.resolve(detectOutlookAccount());
  }

  if (msg.type === 'SET_KEEPALIVE') {
    setKeepalive(Boolean(msg.active));
    return Promise.resolve({ ok: true });
  }

  if (msg.type === 'ABORT_SEND') {
    abortActiveOutlookSend();
    return Promise.resolve({ ok: true });
  }

  if (msg.type === 'SEND_EMAIL' && msg.payload) {
    return sendEmailInOutlookTab(msg.payload);
  }

  return undefined;
});
