import browser from 'webextension-polyfill';
import type {
  ContentSendResult,
  GitHubEnrichment,
  GitHubRateLimitInfo,
  RuntimeRequest,
  SendEmailPayload,
} from '../shared/types';
import { db } from '../shared/db';
import { loadSettings } from '../shared/settings';
import { plainTextToHtml } from '../shared/templateEngine';
import {
  getBrowserDisplayName,
  getSupportedProvidersLabel,
  isPlaceholderEmail,
} from '../shared/platform';
import {
  createOutlookContainerAccount,
  discoverOutlookAccounts,
  markAccountTabClosed,
  reopenAccountTabInBackground,
  resolveAccountTabId,
} from './accountRegistry';
import { runnerManager } from './accountRunner';
import { DEFAULT_GITHUB_OPTIONS, inspectGitHubTarget } from './githubClient';
import {
  listXpikiModels,
  parseContactsWithXpiki,
  promptRequestsGitHubScan,
  tailorEmailWithXpiki,
  testXpikiConnection,
} from './xpikiClient';

// Keepalive ports opened by Outlook content scripts during active campaigns (supports N accounts)
const activeKeepalivePorts = new Set<browser.Runtime.Port>();
// Cancellation flags for batch GitHub inspection
const cancelledGitHubBatches = new Set<string>();

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== 'outlook-keepalive') return;
  activeKeepalivePorts.add(port);
  port.onMessage.addListener(() => {
    // Heartbeat keeps MV3 event page alive during short intervals
  });
  port.onDisconnect.addListener(() => {
    activeKeepalivePorts.delete(port);
  });
});

// Wake background scheduler when Firefox alarm triggers
browser.alarms.onAlarm.addListener((alarm) => {
  void runnerManager.handleAlarm(alarm.name);
});

// Auto-pause only the runner whose mail tab was closed, and mark its account closed immediately
browser.tabs.onRemoved.addListener((tabId) => {
  void markAccountTabClosed(tabId);
  void runnerManager.handleTabClosed(tabId);
});

// On browser restart, safely pause any previously running campaigns so nothing sends unexpectedly
browser.runtime.onStartup.addListener(() => {
  void (async () => {
    const stale = await db.campaigns.where('status').equals('running').toArray();
    for (const c of stale) {
      await db.campaigns.update(c.id, {
        status: 'paused',
        nextSendAt: undefined,
        lastError: `Paused automatically after ${getBrowserDisplayName()} restarted. Click Resume to continue.`,
        updatedAt: Date.now(),
      });
    }
  })();
});

async function openOrFocusDashboard(hash?: string): Promise<void> {
  const baseUrl = browser.runtime.getURL('dashboard.html');
  const fullUrl = hash ? `${baseUrl}#${hash}` : baseUrl;

  const existing = await browser.tabs.query({ url: `${baseUrl}*` });
  if (existing.length > 0 && existing[0].id !== undefined) {
    await browser.tabs.update(existing[0].id, { active: true, url: fullUrl });
    if (existing[0].windowId !== undefined) {
      await browser.windows.update(existing[0].windowId, { focused: true });
    }
    return;
  }
  await browser.tabs.create({ url: fullUrl, active: true });
}

async function handleInspectGitHubOne(
  campaignId: string,
  recipientId: string,
): Promise<{
  ok: boolean;
  data?: GitHubEnrichment;
  rateLimit?: GitHubRateLimitInfo;
  error?: string;
}> {
  const [campaign, recipient, settings] = await Promise.all([
    db.campaigns.get(campaignId),
    db.recipients.get(recipientId),
    loadSettings(),
  ]);
  if (!campaign || !recipient) {
    return { ok: false, error: 'Campaign or recipient not found.' };
  }
  if (!recipient.githubUrl?.trim()) {
    return { ok: false, error: 'Recipient does not have a GitHub URL.' };
  }

  const opts = { ...DEFAULT_GITHUB_OPTIONS, ...(campaign.tailorConfig.githubOptions ?? {}) };
  await db.recipients.update(recipientId, {
    githubStatus: 'fetching',
    githubError: undefined,
  });

  try {
    const res = await inspectGitHubTarget(
      recipient.githubUrl,
      opts,
      settings.github?.personalAccessToken,
    );
    await db.recipients.update(recipientId, {
      githubUrl: res.data.profileUrl,
      githubData: res.data,
      githubStatus: 'ready',
      githubError: undefined,
    });
    return { ok: true, data: res.data, rateLimit: res.rateLimit };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db.recipients.update(recipientId, {
      githubStatus: 'error',
      githubError: error,
    });
    return { ok: false, error };
  }
}

async function handleInspectGitHubAll(
  campaignId: string,
  onlyPending = true,
): Promise<{
  ok: boolean;
  inspected: number;
  failed: number;
  cancelled?: boolean;
  rateLimit?: GitHubRateLimitInfo;
  error?: string;
}> {
  cancelledGitHubBatches.delete(campaignId);
  const [campaign, recipients] = await Promise.all([
    db.campaigns.get(campaignId),
    db.recipients.where('campaignId').equals(campaignId).sortBy('orderIndex'),
  ]);
  if (!campaign) {
    return { ok: false, inspected: 0, failed: 0, error: 'Campaign not found.' };
  }

  const targets = recipients.filter((r) => {
    if (!r.githubUrl?.trim()) return false;
    return onlyPending ? r.githubStatus !== 'ready' : true;
  });

  let inspected = 0;
  let failed = 0;
  let latestRateLimit: GitHubRateLimitInfo | undefined;
  let cursor = 0;
  const concurrency = 3;

  const worker = async () => {
    while (cursor < targets.length) {
      if (cancelledGitHubBatches.has(campaignId)) break;
      const rec = targets[cursor++];
      const res = await handleInspectGitHubOne(campaignId, rec.id);
      if (res.rateLimit) latestRateLimit = res.rateLimit;
      if (res.ok) inspected++;
      else {
        failed++;
        // Stop immediately on GitHub rate limit so we don't burn remaining requests
        if (res.error?.toLowerCase().includes('rate limit')) {
          cancelledGitHubBatches.add(campaignId);
          break;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  const cancelled = cancelledGitHubBatches.has(campaignId);
  cancelledGitHubBatches.delete(campaignId);
  return { ok: failed === 0, inspected, failed, cancelled, rateLimit: latestRateLimit };
}

async function handleTailorOne(
  campaignId: string,
  recipientId: string,
): Promise<{ ok: boolean; subject?: string; body?: string; error?: string }> {
  const [campaign, rawRecipient, settings] = await Promise.all([
    db.campaigns.get(campaignId),
    db.recipients.get(recipientId),
    loadSettings(),
  ]);
  if (!campaign || !rawRecipient) {
    return { ok: false, error: 'Campaign or recipient not found.' };
  }
  const account = await db.accounts.get(campaign.accountKey);

  // Lazy on-demand GitHub inspection ONLY when user's Additional Prompt (or recipient prompt) asks to scan GitHub/repos
  let recipient = rawRecipient;
  const ghOpts = { ...DEFAULT_GITHUB_OPTIONS, ...(campaign.tailorConfig.githubOptions ?? {}) };
  const wantsGitHubScan = promptRequestsGitHubScan(
    campaign.tailorConfig.additionalPrompt,
    recipient.customPrompt,
  );
  if (
    ghOpts.enabled &&
    wantsGitHubScan &&
    recipient.githubUrl?.trim() &&
    recipient.githubStatus !== 'ready'
  ) {
    const ghRes = await handleInspectGitHubOne(campaignId, recipientId);
    if (ghRes.ok && ghRes.data) {
      recipient = { ...recipient, githubData: ghRes.data, githubStatus: 'ready' };
    }
  }

  await db.recipients.update(recipientId, { tailorStatus: 'generating', tailorError: undefined });
  try {
    const res = await tailorEmailWithXpiki({
      aiConfig: settings.ai,
      modelOverride: campaign.tailorConfig.modelOverride,
      masterSubject: campaign.tailorConfig.masterSubject,
      masterBody: campaign.tailorConfig.masterBody,
      instructions: campaign.tailorConfig.instructions,
      additionalPrompt: campaign.tailorConfig.additionalPrompt,
      recipientPrompt: recipient.customPrompt,
      tailorWithoutBio: campaign.tailorConfig.tailorWithoutBio,
      recipient,
      sender: account?.senderProfile,
    });
    await db.recipients.update(recipientId, {
      tailoredSubject: res.subject,
      tailoredBody: res.body,
      tailorStatus: 'ready',
      tailorError: undefined,
    });
    return { ok: true, subject: res.subject, body: res.body };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await db.recipients.update(recipientId, {
      tailorStatus: 'error',
      tailorError: error,
    });
    return { ok: false, error };
  }
}

async function handleTailorAll(
  campaignId: string,
  onlyMissing = true,
): Promise<{ ok: boolean; generated: number; failed: number; error?: string }> {
  const [campaign, recipients, settings] = await Promise.all([
    db.campaigns.get(campaignId),
    db.recipients.where('campaignId').equals(campaignId).sortBy('orderIndex'),
    loadSettings(),
  ]);
  if (!campaign) return { ok: false, generated: 0, failed: 0, error: 'Campaign not found.' };

  const targets = onlyMissing
    ? recipients.filter((r) => r.tailorStatus !== 'ready')
    : recipients;

  const concurrency = Math.max(1, Math.min(6, settings.ai.maxConcurrency || 3));
  let generated = 0;
  let failed = 0;
  let cursor = 0;

  const worker = async () => {
    while (cursor < targets.length) {
      const idx = cursor++;
      const rec = targets[idx];
      const res = await handleTailorOne(campaignId, rec.id);
      if (res.ok) generated++;
      else failed++;
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return { ok: failed === 0, generated, failed };
}

async function handleTestBackgroundDraft(
  accountKey: string,
): Promise<{ ok: boolean; message?: string; error?: string }> {
  const account = await db.accounts.get(accountKey);
  if (!account) return { ok: false, error: 'Account not found.' };

  const tabId = await resolveAccountTabId(accountKey);
  if (tabId === null) {
    return {
      ok: false,
      error: `No open logged-in ${getSupportedProvidersLabel()} tab found for ${account.email} (${account.containerName}).`,
    };
  }

  const verifiedEmail = isPlaceholderEmail(account.email) ? '' : account.email;
  const bodyText = `This is a MailMate background-tab test draft created at ${new Date().toLocaleTimeString()} without stealing your tab focus.\n\nYou can safely delete this draft.`;
  const payload: SendEmailPayload = {
    expectedEmail: verifiedEmail,
    to: verifiedEmail ? [verifiedEmail] : [],
    subject: `[MailMate Background Test] ${new Date().toLocaleTimeString()}`,
    bodyHtml: plainTextToHtml(bodyText),
    bodyText,
    dryRunMode: 'save_draft',
  };

  try {
    const res = (await browser.tabs.sendMessage(tabId, {
      type: 'SEND_EMAIL',
      payload,
    })) as ContentSendResult;

    if (res.ok) {
      return {
        ok: true,
        message: `Success! Draft created silently in ${account.email} (${account.containerName}) without stealing focus.`,
      };
    }
    return { ok: false, error: res.error || 'Background draft test failed.' };
  } catch (err) {
    return {
      ok: false,
      error: `Tab communication failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

browser.runtime.onMessage.addListener((rawMsg: unknown) => {
  const msg = rawMsg as RuntimeRequest;
  if (!msg || typeof msg.type !== 'string') return undefined;

  return (async () => {
    switch (msg.type) {
      case 'DISCOVER_ACCOUNTS': {
        const accounts = await discoverOutlookAccounts();
        return { ok: true, accounts };
      }

      case 'CREATE_OUTLOOK_CONTAINER':
        return createOutlookContainerAccount(msg.name, msg.origin);

      case 'GET_LIVE_STATUS': {
        const runners = await runnerManager.getLiveSnapshots();
        return { ok: true, runners };
      }

      case 'START_CAMPAIGN':
      case 'RESUME_CAMPAIGN':
        return runnerManager.startCampaign(msg.campaignId);

      case 'PAUSE_CAMPAIGN':
        return runnerManager.pauseCampaign(msg.campaignId);

      case 'PAUSE_ALL_CAMPAIGNS':
        return runnerManager.pauseAllCampaigns();

      case 'STOP_CAMPAIGN':
        return runnerManager.stopCampaign(msg.campaignId);

      case 'RETRY_FAILED':
        return runnerManager.retryFailed(msg.campaignId);

      case 'REOPEN_ACCOUNT_TAB':
        return reopenAccountTabInBackground(msg.accountKey, Boolean(msg.dedicatedWindow));

      case 'TEST_BACKGROUND_DRAFT':
        return handleTestBackgroundDraft(msg.accountKey);

      case 'GITHUB_INSPECT_ONE':
        return handleInspectGitHubOne(msg.campaignId, msg.recipientId);

      case 'GITHUB_INSPECT_ALL':
        return handleInspectGitHubAll(msg.campaignId, msg.onlyPending ?? true);

      case 'GITHUB_CANCEL_BATCH':
        cancelledGitHubBatches.add(msg.campaignId);
        return { ok: true };

      case 'XPIKI_LIST_MODELS': {
        try {
          const settings = await loadSettings();
          const models = await listXpikiModels(
            msg.baseUrl ?? settings.ai.baseUrl,
            msg.apiKey ?? settings.ai.apiKey,
          );
          return { ok: true, models };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'XPIKI_TEST_CONNECTION': {
        const settings = await loadSettings();
        return testXpikiConnection(
          msg.baseUrl ?? settings.ai.baseUrl,
          msg.apiKey ?? settings.ai.apiKey,
          msg.model ?? settings.ai.defaultModel,
        );
      }

      case 'XPIKI_TAILOR_ONE':
        return handleTailorOne(msg.campaignId, msg.recipientId);

      case 'XPIKI_TAILOR_ALL':
        return handleTailorAll(msg.campaignId, msg.onlyMissing ?? true);

      case 'XPIKI_PARSE_CONTACTS': {
        try {
          const settings = await loadSettings();
          const contacts = await parseContactsWithXpiki(settings.ai, msg.rawText);
          return { ok: true, contacts };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }

      case 'OPEN_DASHBOARD':
        await openOrFocusDashboard(msg.hash);
        return { ok: true };

      default:
        return { ok: false, error: 'Unknown message type.' };
    }
  })();
});
