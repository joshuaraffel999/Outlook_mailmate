import browser from 'webextension-polyfill';
import type {
  Campaign,
  ContentSendResult,
  LiveRunnerSnapshot,
  Recipient,
  SendEmailPayload,
} from '../shared/types';
import {
  db,
  getAccountDailyCount,
  incrementAccountDailyCount,
  logActivity,
  recomputeCampaignStats,
} from '../shared/db';
import { computeNextDelayMs, formatDuration } from '../shared/intervalPresets';
import { plainTextToHtml, renderTemplate } from '../shared/templateEngine';
import { loadSettings } from '../shared/settings';
import { resolveAccountTabId } from './accountRegistry';
import { tailorEmailWithXpiki } from './xpikiClient';

interface AccountRunnerState {
  accountKey: string;
  campaignId: string;
  campaignName: string;
  boundTabId?: number;
  timerId?: ReturnType<typeof setTimeout>;
  busy: boolean;
  stopped: boolean;
  currentPhase: LiveRunnerSnapshot['currentPhase'];
  currentRecipientEmail?: string;
  nextSendAt?: number;
  lastDelaySec?: number;
}

const ALARM_PREFIX = 'mailmate_send::';

/**
 * Isolated multi-account campaign orchestrator.
 * Each Outlook accountKey gets its own independent runner, timer, alarm, and Outlook tab.
 */
export class MultiAccountRunnerManager {
  private runners = new Map<string, AccountRunnerState>();

  private alarmName(accountKey: string): string {
    return `${ALARM_PREFIX}${accountKey}`;
  }

  async notifyUser(title: string, message: string): Promise<void> {
    try {
      const settings = await loadSettings();
      if (!settings.behavior.notificationsEnabled) return;
      if (browser.notifications?.create) {
        await browser.notifications.create({
          type: 'basic',
          iconUrl: browser.runtime.getURL('icons/icon128.png'),
          title: `MailMate: ${title}`,
          message,
        });
      }
    } catch {
      // ignore notification error
    }
  }

  private async setTabKeepalive(tabId: number | undefined, active: boolean): Promise<void> {
    if (tabId === undefined) return;
    try {
      await browser.tabs.sendMessage(tabId, { type: 'SET_KEEPALIVE', active });
    } catch {
      // Tab may already be closed
    }
  }

  async getLiveSnapshots(): Promise<LiveRunnerSnapshot[]> {
    const snapshots: LiveRunnerSnapshot[] = [];
    for (const runner of this.runners.values()) {
      const cmp = await db.campaigns.get(runner.campaignId);
      if (!cmp) continue;
      snapshots.push({
        accountKey: runner.accountKey,
        campaignId: runner.campaignId,
        campaignName: cmp.name,
        status: cmp.status,
        currentRecipientEmail: runner.currentRecipientEmail,
        currentPhase: runner.currentPhase,
        nextSendAt: runner.nextSendAt,
        lastDelaySec: runner.lastDelaySec,
        sent: cmp.stats.sent,
        failed: cmp.stats.failed,
        pending: cmp.stats.pending,
        total: cmp.stats.total,
      });
    }
    return snapshots;
  }

  async startCampaign(campaignId: string): Promise<{ ok: boolean; error?: string }> {
    const campaign = await db.campaigns.get(campaignId);
    if (!campaign) {
      return { ok: false, error: 'Campaign not found.' };
    }

    const accountKey = campaign.accountKey || 'simulate-only';

    // Strict per-account lock: only one campaign per Outlook account at a time
    const existing = this.runners.get(accountKey);
    if (existing && existing.campaignId !== campaignId && !existing.stopped) {
      return {
        ok: false,
        error: `Another campaign ("${existing.campaignName}") is already running on this Outlook account. Pause it first or run on a different Outlook account.`,
      };
    }

    // Verify Outlook tab exists (unless pure simulation mode)
    let boundTabId: number | undefined;
    if (campaign.scheduleConfig.dryRunMode !== 'simulate') {
      const tabId = await resolveAccountTabId(campaign.accountKey);
      if (tabId === null) {
        return {
          ok: false,
          error:
            'No open, logged-in Outlook tab found for this account. Open Outlook in the right Firefox container (or click Reopen in Background) and try again.',
        };
      }
      boundTabId = tabId;
    }

    // Reset any stuck 'sending' rows back to 'pending' (crash recovery)
    await db.recipients
      .where('[campaignId+sendStatus]')
      .equals([campaignId, 'sending'])
      .modify({ sendStatus: 'pending' });

    await recomputeCampaignStats(campaignId);

    const state: AccountRunnerState = {
      accountKey,
      campaignId,
      campaignName: campaign.name,
      boundTabId,
      busy: false,
      stopped: false,
      currentPhase: 'idle',
    };
    this.runners.set(accountKey, state);

    await db.campaigns.update(campaignId, {
      status: 'running',
      lastError: undefined,
      nextSendAt: undefined,
      updatedAt: Date.now(),
    });

    await logActivity({
      campaignId,
      accountKey,
      level: 'info',
      message: `Campaign started (${campaign.deliveryMode}, ${campaign.composeMode}, dryRun=${campaign.scheduleConfig.dryRunMode}).`,
    });

    await this.setTabKeepalive(boundTabId, true);

    // Kick off first send unit asynchronously without blocking message response
    void this.processNextUnit(accountKey);
    return { ok: true };
  }

  private async abortTabSend(tabId: number | undefined): Promise<void> {
    if (tabId === undefined) return;
    try {
      await browser.tabs.sendMessage(tabId, { type: 'ABORT_SEND' });
    } catch {
      // Tab may already be closed
    }
  }

  async pauseCampaign(campaignId: string, reason?: string): Promise<{ ok: boolean; error?: string }> {
    const campaign = await db.campaigns.get(campaignId);
    if (!campaign) return { ok: false, error: 'Campaign not found.' };

    const accountKey = campaign.accountKey || 'simulate-only';
    const runner = this.runners.get(accountKey);
    if (runner && runner.campaignId === campaignId) {
      runner.stopped = true;
      if (runner.timerId) clearTimeout(runner.timerId);
      await this.abortTabSend(runner.boundTabId);
      await this.setTabKeepalive(runner.boundTabId, false);
      this.runners.delete(accountKey);
    }

    await browser.alarms.clear(this.alarmName(accountKey));

    await db.campaigns.update(campaignId, {
      status: 'paused',
      nextSendAt: undefined,
      lastError: reason,
      updatedAt: Date.now(),
    });

    await logActivity({
      campaignId,
      accountKey,
      level: reason ? 'warn' : 'info',
      message: reason ? `Campaign paused: ${reason}` : 'Campaign paused by user.',
    });

    if (reason) {
      await this.notifyUser(`Paused — ${campaign.name}`, reason);
    }
    return { ok: true };
  }

  async stopCampaign(campaignId: string): Promise<{ ok: boolean; error?: string }> {
    const campaign = await db.campaigns.get(campaignId);
    if (!campaign) return { ok: false, error: 'Campaign not found.' };

    const accountKey = campaign.accountKey || 'simulate-only';
    const runner = this.runners.get(accountKey);
    if (runner && runner.campaignId === campaignId) {
      runner.stopped = true;
      if (runner.timerId) clearTimeout(runner.timerId);
      await this.abortTabSend(runner.boundTabId);
      await this.setTabKeepalive(runner.boundTabId, false);
      this.runners.delete(accountKey);
    }

    await browser.alarms.clear(this.alarmName(accountKey));
    await db.campaigns.update(campaignId, {
      status: 'stopped',
      nextSendAt: undefined,
      updatedAt: Date.now(),
    });

    await logActivity({
      campaignId,
      accountKey,
      level: 'info',
      message: 'Campaign stopped by user.',
    });
    return { ok: true };
  }

  async retryFailed(campaignId: string): Promise<{ ok: boolean; count: number; error?: string }> {
    const failedRows = await db.recipients
      .where('[campaignId+sendStatus]')
      .equals([campaignId, 'failed'])
      .toArray();
    for (const r of failedRows) {
      await db.recipients.update(r.id, {
        sendStatus: 'pending',
        errorMessage: undefined,
      });
    }
    await recomputeCampaignStats(campaignId);
    const startRes = await this.startCampaign(campaignId);
    return { ok: startRes.ok, count: failedRows.length, error: startRes.error };
  }

  async handleTabClosed(tabId: number): Promise<void> {
    for (const runner of Array.from(this.runners.values())) {
      if (runner.boundTabId === tabId) {
        await this.pauseCampaign(
          runner.campaignId,
          'Bound Outlook tab was closed. Reopen it in the original container and click Resume.',
        );
      }
    }
  }

  async handleAlarm(alarmName: string): Promise<void> {
    if (!alarmName.startsWith(ALARM_PREFIX)) return;
    const accountKey = alarmName.slice(ALARM_PREFIX.length);
    let runner = this.runners.get(accountKey);

    // If MV3 event page woke from idle, reconstruct runner from IndexedDB
    if (!runner) {
      const runningCampaign = await db.campaigns
        .where('accountKey')
        .equals(accountKey)
        .filter((c) => c.status === 'running')
        .first();
      if (!runningCampaign) return;

      const tabId =
        runningCampaign.scheduleConfig.dryRunMode === 'simulate'
          ? undefined
          : (await resolveAccountTabId(accountKey)) ?? undefined;

      runner = {
        accountKey,
        campaignId: runningCampaign.id,
        campaignName: runningCampaign.name,
        boundTabId: tabId,
        busy: false,
        stopped: false,
        currentPhase: 'idle',
      };
      this.runners.set(accountKey, runner);
    }

    if (runner.timerId) {
      clearTimeout(runner.timerId);
      runner.timerId = undefined;
    }
    await this.processNextUnit(accountKey);
  }

  private async scheduleNextTick(runner: AccountRunnerState, campaign: Campaign): Promise<void> {
    if (runner.stopped) return;
    const delayMs = computeNextDelayMs(campaign.scheduleConfig);
    const nextSendAt = Date.now() + delayMs;
    runner.currentPhase = 'waiting';
    runner.nextSendAt = nextSendAt;
    runner.lastDelaySec = Math.round(delayMs / 1000);

    await db.campaigns.update(campaign.id, { nextSendAt, updatedAt: Date.now() });

    await logActivity({
      campaignId: campaign.id,
      accountKey: runner.accountKey,
      level: 'info',
      message: `Waiting ${formatDuration(delayMs / 1000)} before next send (${
        campaign.scheduleConfig.randomEnabled ? 'random' : 'fixed'
      }).`,
    });

    // Dual scheduler: in-memory timer for exact sub-minute accuracy + browser.alarm watchdog
    if (runner.timerId) clearTimeout(runner.timerId);
    runner.timerId = setTimeout(() => {
      void this.processNextUnit(runner.accountKey);
    }, delayMs);

    try {
      await browser.alarms.create(this.alarmName(runner.accountKey), {
        when: nextSendAt + 1500,
      });
    } catch {
      // ignore alarm error
    }
  }

  private async processNextUnit(accountKey: string): Promise<void> {
    const runner = this.runners.get(accountKey);
    if (!runner || runner.stopped || runner.busy) return;
    runner.busy = true;
    runner.nextSendAt = undefined;

    try {
      const campaign = await db.campaigns.get(runner.campaignId);
      if (!campaign || campaign.status !== 'running') {
        runner.stopped = true;
        this.runners.delete(accountKey);
        return;
      }

      const account = await db.accounts.get(campaign.accountKey);

      // Check per-account daily limit
      const dailyLimit = campaign.scheduleConfig.dailyLimit ?? 0;
      if (dailyLimit > 0 && campaign.scheduleConfig.dryRunMode === 'off') {
        const todaySent = await getAccountDailyCount(campaign.accountKey);
        if (todaySent >= dailyLimit) {
          await this.pauseCampaign(
            campaign.id,
            `Daily send cap (${dailyLimit}) reached for ${account?.email || campaign.accountKey}.`,
          );
          return;
        }
      }

      // Fetch next pending recipient(s)
      const pendingRows = await db.recipients
        .where('[campaignId+sendStatus]')
        .equals([campaign.id, 'pending'])
        .sortBy('orderIndex');

      if (pendingRows.length === 0) {
        // Campaign finished!
        runner.stopped = true;
        await this.setTabKeepalive(runner.boundTabId, false);
        await browser.alarms.clear(this.alarmName(accountKey));
        this.runners.delete(accountKey);

        const stats = await recomputeCampaignStats(campaign.id);
        await db.campaigns.update(campaign.id, {
          status: 'completed',
          nextSendAt: undefined,
          updatedAt: Date.now(),
        });
        await logActivity({
          campaignId: campaign.id,
          accountKey,
          level: 'info',
          message: `Campaign completed! Sent: ${stats.sent}, Failed: ${stats.failed}.`,
        });
        await this.notifyUser(
          `Completed — ${campaign.name}`,
          `Sent ${stats.sent} email(s), ${stats.failed} failed.`,
        );
        return;
      }

      const batch: Recipient[] =
        campaign.deliveryMode === 'bulk'
          ? pendingRows.slice(0, Math.max(1, campaign.bulkConfig.batchSize))
          : [pendingRows[0]];

      runner.currentRecipientEmail =
        batch.length === 1 ? batch[0].email : `${batch[0].email} (+${batch.length - 1} more)`;

      // Mark batch as 'sending' atomically
      for (const r of batch) {
        await db.recipients.update(r.id, {
          sendStatus: 'sending',
          attempts: r.attempts + 1,
        });
      }

      // Prepare subject & body
      let finalSubject = '';
      let finalBodyText = '';

      if (campaign.composeMode === 'tailor' && batch.length === 1) {
        const rec = batch[0];
        if (rec.tailorStatus === 'ready' && rec.tailoredSubject && rec.tailoredBody) {
          finalSubject = rec.tailoredSubject;
          finalBodyText = rec.tailoredBody;
        } else {
          runner.currentPhase = 'tailoring';
          const settings = await loadSettings();
          try {
            const tailored = await tailorEmailWithXpiki({
              aiConfig: settings.ai,
              modelOverride: campaign.tailorConfig.modelOverride,
              masterSubject: campaign.tailorConfig.masterSubject,
              masterBody: campaign.tailorConfig.masterBody,
              instructions: campaign.tailorConfig.instructions,
              additionalPrompt: campaign.tailorConfig.additionalPrompt,
              recipientPrompt: rec.customPrompt,
              tailorWithoutBio: campaign.tailorConfig.tailorWithoutBio,
              recipient: rec,
              sender: account?.senderProfile,
            });
            finalSubject = tailored.subject;
            finalBodyText = tailored.body;
            await db.recipients.update(rec.id, {
              tailoredSubject: tailored.subject,
              tailoredBody: tailored.body,
              tailorStatus: 'ready',
              tailorError: undefined,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await db.recipients.update(rec.id, {
              sendStatus: 'failed',
              tailorStatus: 'error',
              tailorError: msg,
              errorMessage: `AI Tailor failed: ${msg}`,
            });
            await recomputeCampaignStats(campaign.id);
            await logActivity({
              campaignId: campaign.id,
              accountKey,
              recipientId: rec.id,
              level: 'error',
              message: `AI Tailor failed for ${rec.email}: ${msg}`,
            });
            if (pendingRows.length > batch.length) {
              await this.scheduleNextTick(runner, campaign);
            } else {
              void this.processNextUnit(accountKey);
            }
            return;
          }
        }
      } else {
        // Normal mode (individual or bulk)
        const ctxRecipient = batch.length === 1 ? batch[0] : undefined;
        finalSubject = renderTemplate(campaign.normalTemplate.subject, {
          recipient: ctxRecipient,
          sender: account?.senderProfile,
        });
        finalBodyText = renderTemplate(campaign.normalTemplate.body, {
          recipient: ctxRecipient,
          sender: account?.senderProfile,
        });
      }

      const finalBodyHtml = plainTextToHtml(finalBodyText);
      const emails = batch.map((r) => r.email);

      const payload: SendEmailPayload = {
        expectedEmail: account?.email ?? '',
        to:
          campaign.deliveryMode === 'bulk'
            ? campaign.bulkConfig.field === 'to'
              ? emails
              : account?.email
              ? [account.email]
              : []
            : emails,
        cc:
          campaign.deliveryMode === 'bulk' && campaign.bulkConfig.field === 'cc'
            ? emails
            : undefined,
        bcc:
          campaign.deliveryMode === 'bulk' && campaign.bulkConfig.field === 'bcc'
            ? emails
            : undefined,
        subject: finalSubject,
        bodyHtml: finalBodyHtml,
        bodyText: finalBodyText,
        dryRunMode: campaign.scheduleConfig.dryRunMode,
      };

      // Dispatch email
      runner.currentPhase = 'sending';
      let result: ContentSendResult;

      if (campaign.scheduleConfig.dryRunMode === 'simulate') {
        await new Promise((r) => setTimeout(r, 400));
        result = { ok: true, mode: 'simulate' };
      } else {
        runner.currentPhase = 'verifying';
        const tabId = await resolveAccountTabId(campaign.accountKey);
        if (tabId === null) {
          // Revert batch to pending and pause cleanly
          for (const r of batch) {
            await db.recipients.update(r.id, { sendStatus: 'pending' });
          }
          await this.pauseCampaign(
            campaign.id,
            `Outlook tab for ${account?.email || campaign.accountKey} is unavailable. Reopen and resume.`,
          );
          return;
        }
        runner.boundTabId = tabId;
        await this.setTabKeepalive(tabId, true);

        runner.currentPhase = 'sending';
        try {
          result = (await browser.tabs.sendMessage(tabId, {
            type: 'SEND_EMAIL',
            payload,
          })) as ContentSendResult;
        } catch (err) {
          result = {
            ok: false,
            mode: campaign.scheduleConfig.dryRunMode,
            code: 'UI_NOT_READY',
            error: `Could not communicate with Outlook tab: ${
              err instanceof Error ? err.message : String(err)
            }`,
          };
        }
      }

      // If user paused or stopped while SEND_EMAIL was in-flight, revert 'sending' back to 'pending' cleanly
      if (runner.stopped) {
        for (const r of batch) {
          await db.recipients.update(r.id, { sendStatus: 'pending' });
        }
        await recomputeCampaignStats(campaign.id);
        return;
      }

      // Handle critical account/rate-limit stops by pausing the campaign immediately
      if (
        !result.ok &&
        (result.code === 'ACCOUNT_MISMATCH' ||
          result.code === 'NOT_LOGGED_IN' ||
          result.code === 'RATE_LIMITED')
      ) {
        for (const r of batch) {
          await db.recipients.update(r.id, { sendStatus: 'pending' });
        }
        await this.pauseCampaign(campaign.id, result.error || 'Paused for safety.');
        return;
      }

      if (result.ok) {
        const sentAt = Date.now();
        for (const r of batch) {
          await db.recipients.update(r.id, {
            sendStatus: 'sent',
            sentAt,
            errorMessage: undefined,
            tailoredSubject: finalSubject,
          });
        }
        if (campaign.scheduleConfig.dryRunMode === 'off') {
          await incrementAccountDailyCount(campaign.accountKey, batch.length);
        }
        await logActivity({
          campaignId: campaign.id,
          accountKey,
          recipientId: batch.length === 1 ? batch[0].id : undefined,
          level: 'info',
          message: `${
            result.mode === 'save_draft'
              ? 'Saved draft'
              : result.mode === 'simulate'
              ? 'Simulated send'
              : 'Sent'
          } to ${runner.currentRecipientEmail} — "${finalSubject.slice(0, 60)}"`,
        });
      } else {
        for (const r of batch) {
          await db.recipients.update(r.id, {
            sendStatus: 'failed',
            errorMessage: result.error || 'Unknown send error',
          });
        }
        await logActivity({
          campaignId: campaign.id,
          accountKey,
          recipientId: batch.length === 1 ? batch[0].id : undefined,
          level: 'error',
          message: `Failed for ${runner.currentRecipientEmail}: ${result.error}`,
        });
      }

      await recomputeCampaignStats(campaign.id);

      // Schedule next unit if more pending remain
      const remaining = await db.recipients
        .where('[campaignId+sendStatus]')
        .equals([campaign.id, 'pending'])
        .count();

      if (remaining > 0 && !runner.stopped) {
        await this.scheduleNextTick(runner, campaign);
      } else if (!runner.stopped) {
        // Trigger immediate completion pass
        runner.busy = false;
        void this.processNextUnit(accountKey);
        return;
      }
    } finally {
      runner.busy = false;
    }
  }
}

export const runnerManager = new MultiAccountRunnerManager();
