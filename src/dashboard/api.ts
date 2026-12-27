import browser from 'webextension-polyfill';
import type {
  LiveRunnerSnapshot,
  OutlookAccount,
  RuntimeRequest,
  XPIKIModelInfo,
} from '../shared/types';

async function sendBg<T = unknown>(msg: RuntimeRequest): Promise<T> {
  return (await browser.runtime.sendMessage(msg)) as T;
}

export const bgApi = {
  discoverAccounts: () =>
    sendBg<{ ok: boolean; accounts: OutlookAccount[]; error?: string }>({
      type: 'DISCOVER_ACCOUNTS',
    }),

  getLiveStatus: () =>
    sendBg<{ ok: boolean; runners: LiveRunnerSnapshot[] }>({
      type: 'GET_LIVE_STATUS',
    }),

  startCampaign: (campaignId: string) =>
    sendBg<{ ok: boolean; error?: string }>({
      type: 'START_CAMPAIGN',
      campaignId,
    }),

  pauseCampaign: (campaignId: string) =>
    sendBg<{ ok: boolean; error?: string }>({
      type: 'PAUSE_CAMPAIGN',
      campaignId,
    }),

  resumeCampaign: (campaignId: string) =>
    sendBg<{ ok: boolean; error?: string }>({
      type: 'RESUME_CAMPAIGN',
      campaignId,
    }),

  stopCampaign: (campaignId: string) =>
    sendBg<{ ok: boolean; error?: string }>({
      type: 'STOP_CAMPAIGN',
      campaignId,
    }),

  retryFailed: (campaignId: string) =>
    sendBg<{ ok: boolean; count?: number; error?: string }>({
      type: 'RETRY_FAILED',
      campaignId,
    }),

  reopenAccountTab: (accountKey: string, dedicatedWindow = false) =>
    sendBg<{ ok: boolean; tabId?: number; error?: string }>({
      type: 'REOPEN_ACCOUNT_TAB',
      accountKey,
      dedicatedWindow,
    }),

  testBackgroundDraft: (accountKey: string) =>
    sendBg<{ ok: boolean; message?: string; error?: string }>({
      type: 'TEST_BACKGROUND_DRAFT',
      accountKey,
    }),

  listXpikiModels: (baseUrl?: string, apiKey?: string) =>
    sendBg<{ ok: boolean; models?: XPIKIModelInfo[]; error?: string }>({
      type: 'XPIKI_LIST_MODELS',
      baseUrl,
      apiKey,
    }),

  testXpikiConnection: (baseUrl?: string, apiKey?: string, model?: string) =>
    sendBg<{ ok: boolean; message: string; latencyMs: number }>({
      type: 'XPIKI_TEST_CONNECTION',
      baseUrl,
      apiKey,
      model,
    }),

  tailorOne: (campaignId: string, recipientId: string) =>
    sendBg<{ ok: boolean; subject?: string; body?: string; error?: string }>({
      type: 'XPIKI_TAILOR_ONE',
      campaignId,
      recipientId,
    }),

  tailorAll: (campaignId: string, onlyMissing = true) =>
    sendBg<{ ok: boolean; generated: number; failed: number; error?: string }>({
      type: 'XPIKI_TAILOR_ALL',
      campaignId,
      onlyMissing,
    }),

  parseContactsWithAi: (rawText: string) =>
    sendBg<{
      ok: boolean;
      contacts?: Array<{
        email: string;
        name: string;
        bioText: string;
        customFields: Record<string, string>;
      }>;
      error?: string;
    }>({
      type: 'XPIKI_PARSE_CONTACTS',
      rawText,
    }),

  openDashboard: (hash?: string) =>
    sendBg<{ ok: boolean }>({
      type: 'OPEN_DASHBOARD',
      hash,
    }),
};
