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
import {
  getBrowserDisplayName,
  getSupportedProvidersLabel,
  isChromeBuild,
  isPlaceholderEmail,
} from '../shared/platform';
import { DEFAULT_GITHUB_OPTIONS, inspectGitHubTarget } from './githubClient';
import { promptRequestsGitHubScan, tailorEmailWithXpiki } from './xpikiClient';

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

export function getCampaignAccountKeys(campaign: Pick<Campaign, 'accountKey' | 'accountKeys'>): string[] {
  if (Array.isArray(campaign.accountKeys) && campaign.accountKeys.length > 0) {
    return Array.from(new Set(campaign.accountKeys.filter(Boolean)));
  }
  return campaign.accountKey ? [campaign.accountKey] : [];
}

/**
 * Scalable N-account campaign orchestrator.
 * - Supports 3, 5, 10+ Outlook accounts sending concurrently (configurable maxConcurrentAccounts).
 * - Supports BOTH independent campaigns per account AND Multi-Account Sender Pools (one campaign
 *   distributed atomically round-robin across N selected Outlook accounts concurrently!).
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

  private async abortTabSend(tabId: number | undefined): Promise<void> {
    if (tabId === undefined) return;
    try {
      await browser.tabs.sendMessage(tabId, { type: 'ABORT_SEND' });
    } catch {
      // Tab may already be closed
    }
  }

  private getActiveRunnersForCampaign(campaignId: string): AccountRunnerState[] {
    return Array.from(this.runners.values()).filter(
      (r) => r.campaignId === campaignId && !r.stopped,
    );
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
    const [campaign, settings] = await Promise.all([db.campaigns.get(campaignId), loadSettings()]);
    if (!campaign) {
      return { ok: false, error: 'Campaign not found.' };
    }

    const assignedKeys =
      campaign.scheduleConfig.dryRunMode === 'simulate' && getCampaignAccountKeys(campaign).length === 0
        ? ['simulate-only']
        : getCampaignAccountKeys(campaign);

    if (assignedKeys.length === 0) {
      return {
        ok: false,
        error: `Select at least one ${getSupportedProvidersLabel()} account before starting.`,
      };
    }

    // Check global concurrency limit (default 10, user-configurable)
    const maxConcurrent = Math.max(1, settings.behavior.maxConcurrentAccounts ?? 10);
    const otherActiveCount = Array.from(this.runners.values()).filter(
      (r) => !r.stopped && r.campaignId !== campaignId,
    ).length;

    // Check per-account conflicts (one active campaign per Outlook mailbox)
    const eligibleKeys: string[] = [];
    const conflicts: string[] = [];
    for (const key of assignedKeys) {
      const existing = this.runners.get(key);
      if (existing && existing.campaignId !== campaignId && !existing.stopped) {
        conflicts.push(`${key} (running "${existing.campaignName}")`);
      } else {
        eligibleKeys.push(key);
      }
    }

    if (eligibleKeys.length === 0) {
      return {
        ok: false,
        error: `Assigned ${getSupportedProvidersLabel()} account(s) are already busy: ${conflicts.join(', ')}.`,
      };
    }

    if (otherActiveCount + eligibleKeys.length > maxConcurrent) {
      return {
        ok: false,
        error: `Concurrency limit (${maxConcurrent} simultaneous accounts) reached. Increase "Max Concurrent Accounts" in Settings or pause another campaign.`,
      };
    }

    // Resolve tabs for each eligible account
    const readyAccounts: Array<{ accountKey: string; tabId?: number }> = [];
    for (const key of eligibleKeys) {
      if (campaign.scheduleConfig.dryRunMode === 'simulate') {
        readyAccounts.push({ accountKey: key, tabId: undefined });
      } else {
        const tabId = await resolveAccountTabId(key);
        if (tabId !== null) {
          readyAccounts.push({ accountKey: key, tabId });
        }
      }
    }

    if (readyAccounts.length === 0) {
      const providers = getSupportedProvidersLabel();
      return {
        ok: false,
        error: isChromeBuild()
          ? `No open, logged-in ${providers} tab found for the selected account(s). Open ${providers} in Chrome and try again.`
          : 'No open, logged-in Outlook tab found for the selected account(s). Open Outlook in the matching Firefox container(s) and try again.',
      };
    }

    // Reset any stuck 'sending' rows back to 'pending' (crash recovery)
    await db.recipients
      .where('[campaignId+sendStatus]')
      .equals([campaignId, 'sending'])
      .modify({ sendStatus: 'pending' });

    await recomputeCampaignStats(campaignId);

    await db.campaigns.update(campaignId, {
      status: 'running',
      lastError: undefined,
      nextSendAt: undefined,
      updatedAt: Date.now(),
    });

    await logActivity({
      campaignId,
      accountKey: readyAccounts[0].accountKey,
      level: 'info',
      message: `Campaign started across ${readyAccounts.length} mail account(s) (${campaign.deliveryMode}, ${campaign.composeMode}, dryRun=${campaign.scheduleConfig.dryRunMode}).`,
    });

    // Launch all assigned account runners concurrently with a gentle 2.5s stagger per extra account
    readyAccounts.forEach(({ accountKey, tabId }, index) => {
      const state: AccountRunnerState = {
        accountKey,
        campaignId,
        campaignName: campaign.name,
        boundTabId: tabId,
        busy: false,
        stopped: false,
        currentPhase: index === 0 ? 'idle' : 'waiting',
        nextSendAt: index === 0 ? undefined : Date.now() + index * 2500,
      };
      this.runners.set(accountKey, state);
      void this.setTabKeepalive(tabId, true);

      if (index === 0) {
        void this.processNextUnit(accountKey);
      } else {
        state.timerId = setTimeout(() => {
          void this.processNextUnit(accountKey);
        }, index * 2500);
      }
    });

    return { ok: true };
  }

  private async stopSingleRunner(accountKey: string): Promise<void> {
    const runner = this.runners.get(accountKey);
    if (runner) {
      runner.stopped = true;
      if (runner.timerId) clearTimeout(runner.timerId);
      await this.abortTabSend(runner.boundTabId);
      await this.setTabKeepalive(runner.boundTabId, false);
      this.runners.delete(accountKey);
    }
    await browser.alarms.clear(this.alarmName(accountKey));
  }

  async pauseCampaign(campaignId: string, reason?: string): Promise<{ ok: boolean; error?: string }> {
    const campaign = await db.campaigns.get(campaignId);
    if (!campaign) return { ok: false, error: 'Campaign not found.' };

    const active = this.getActiveRunnersForCampaign(campaignId);
    for (const r of active) {
      await this.stopSingleRunner(r.accountKey);
    }
    // Also clear alarms for all assigned keys in case event page slept
    for (const key of getCampaignAccountKeys(campaign)) {
      await browser.alarms.clear(this.alarmName(key));
    }

    await db.campaigns.update(campaignId, {
      status: 'paused',
      nextSendAt: undefined,
      lastError: reason,
      updatedAt: Date.now(),
    });

    await logActivity({
      campaignId,
      accountKey: campaign.accountKey || 'pool',
      level: reason ? 'warn' : 'info',
      message: reason ? `Campaign paused: ${reason}` : 'Campaign paused by user.',
    });

    if (reason) {
      await this.notifyUser(`Paused — ${campaign.name}`, reason);
    }
    return { ok: true };
  }

  async pauseAllCampaigns(): Promise<{ ok: boolean; pausedCount: number }> {
    const uniqueIds = Array.from(
      new Set(Array.from(this.runners.values()).map((r) => r.campaignId)),
    );
    for (const id of uniqueIds) {
      await this.pauseCampaign(id);
    }
    return { ok: true, pausedCount: uniqueIds.length };
  }

  async stopCampaign(campaignId: string): Promise<{ ok: boolean; error?: string }> {
    const campaign = await db.campaigns.get(campaignId);
    if (!campaign) return { ok: false, error: 'Campaign not found.' };

    const active = this.getActiveRunnersForCampaign(campaignId);
    for (const r of active) {
      await this.stopSingleRunner(r.accountKey);
    }
    for (const key of getCampaignAccountKeys(campaign)) {
      await browser.alarms.clear(this.alarmName(key));
    }

    await db.campaigns.update(campaignId, {
      status: 'stopped',
      nextSendAt: undefined,
      updatedAt: Date.now(),
    });

    await logActivity({
      campaignId,
      accountKey: campaign.accountKey || 'pool',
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
        const campaignId = runner.campaignId;
        await this.stopSingleRunner(runner.accountKey);
        await logActivity({
          campaignId,
          accountKey: runner.accountKey,
          level: 'warn',
          message: `Mail tab for ${runner.accountKey} was closed.`,
        });
        // Only pause the whole campaign if NO other pool accounts remain running
        if (this.getActiveRunnersForCampaign(campaignId).length === 0) {
          await this.pauseCampaign(
            campaignId,
            isChromeBuild()
              ? 'Bound mail tab was closed. Reopen it in Chrome and click Resume.'
              : 'Bound Outlook tab was closed. Reopen it in the original container and click Resume.',
          );
        }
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
        .where('status')
        .equals('running')
        .filter((c) => getCampaignAccountKeys(c).includes(accountKey))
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
      message: `[${runner.accountKey.split('::')[1] || runner.accountKey}] Waiting ${formatDuration(
        delayMs / 1000,
      )} before next send (${campaign.scheduleConfig.randomEnabled ? 'random' : 'fixed'}).`,
    });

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

  /**
   * Atomically claims the next pending recipient(s) inside a Dexie rw transaction
   * so multiple concurrent Outlook accounts on the same campaign NEVER double-send!
   */
  private async claimNextBatch(campaign: Campaign): Promise<Recipient[]> {
    const batchSize =
      campaign.deliveryMode === 'bulk' ? Math.max(1, campaign.bulkConfig.batchSize) : 1;

    return db.transaction('rw', db.recipients, async () => {
      const pendingRows = await db.recipients
        .where('[campaignId+sendStatus]')
        .equals([campaign.id, 'pending'])
        .sortBy('orderIndex');

      if (pendingRows.length === 0) return [];
      const claimed = pendingRows.slice(0, batchSize);
      for (const r of claimed) {
        await db.recipients.update(r.id, {
          sendStatus: 'sending',
          attempts: r.attempts + 1,
        });
      }
      return claimed;
    });
  }

  private async retireAccountOrPauseCampaign(
    runner: AccountRunnerState,
    campaign: Campaign,
    reason: string,
  ): Promise<void> {
    await this.stopSingleRunner(runner.accountKey);
    await logActivity({
      campaignId: campaign.id,
      accountKey: runner.accountKey,
      level: 'warn',
      message: reason,
    });
    // If other accounts in a multi-account sender pool are still running, let them continue!
    if (this.getActiveRunnersForCampaign(campaign.id).length === 0) {
      await this.pauseCampaign(campaign.id, reason);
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

      const account = await db.accounts.get(accountKey);

      // Check per-account daily limit
      const dailyLimit = campaign.scheduleConfig.dailyLimit ?? 0;
      if (dailyLimit > 0 && campaign.scheduleConfig.dryRunMode === 'off') {
        const todaySent = await getAccountDailyCount(accountKey);
        if (todaySent >= dailyLimit) {
          await this.retireAccountOrPauseCampaign(
            runner,
            campaign,
            `Daily send cap (${dailyLimit}) reached for ${account?.email || accountKey}.`,
          );
          return;
        }
      }

      // Atomically claim next pending recipient(s)
      const batch = await this.claimNextBatch(campaign);

      if (batch.length === 0) {
        await this.stopSingleRunner(accountKey);

        // Only mark campaign completed when ALL pool runners are done and zero 'sending' remain
        const stillSending = await db.recipients
          .where('[campaignId+sendStatus]')
          .equals([campaign.id, 'sending'])
          .count();
        if (stillSending === 0 && this.getActiveRunnersForCampaign(campaign.id).length === 0) {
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
        }
        return;
      }

      runner.currentRecipientEmail =
        batch.length === 1 ? batch[0].email : `${batch[0].email} (+${batch.length - 1} more)`;

      // Prepare subject & body
      let finalSubject = '';
      let finalBodyText = '';

      if (campaign.composeMode === 'tailor' && batch.length === 1) {
        let rec = batch[0];
        if (rec.tailorStatus === 'ready' && rec.tailoredSubject && rec.tailoredBody) {
          finalSubject = rec.tailoredSubject;
          finalBodyText = rec.tailoredBody;
        } else {
          runner.currentPhase = 'tailoring';
          const settings = await loadSettings();

          // Lazy on-demand GitHub inspection ONLY when the user's Additional Prompt (or recipient note) asks to scan GitHub/repos
          const ghOpts = { ...DEFAULT_GITHUB_OPTIONS, ...(campaign.tailorConfig.githubOptions ?? {}) };
          const wantsGitHubScan = promptRequestsGitHubScan(
            campaign.tailorConfig.additionalPrompt,
            rec.customPrompt,
          );
          if (
            ghOpts.enabled &&
            wantsGitHubScan &&
            rec.githubUrl?.trim() &&
            rec.githubStatus !== 'ready'
          ) {
            try {
              const inspected = await inspectGitHubTarget(
                rec.githubUrl,
                ghOpts,
                settings.github?.personalAccessToken,
              );
              await db.recipients.update(rec.id, {
                githubData: inspected.data,
                githubStatus: 'ready',
                githubError: undefined,
              });
              rec = { ...rec, githubData: inspected.data, githubStatus: 'ready' };
            } catch (ghErr) {
              const msg = ghErr instanceof Error ? ghErr.message : String(ghErr);
              await db.recipients.update(rec.id, {
                githubStatus: 'error',
                githubError: msg,
              });
              await logActivity({
                campaignId: campaign.id,
                accountKey,
                recipientId: rec.id,
                level: 'warn',
                message: `GitHub inspect skipped for ${rec.email}: ${msg}`,
              });
            }
          }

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
            const more = await db.recipients
              .where('[campaignId+sendStatus]')
              .equals([campaign.id, 'pending'])
              .count();
            if (more > 0) {
              await this.scheduleNextTick(runner, campaign);
            } else {
              runner.busy = false;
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

      const verifiedAccountEmail =
        account?.email && !isPlaceholderEmail(account.email) ? account.email : '';

      const payload: SendEmailPayload = {
        expectedEmail: verifiedAccountEmail,
        to:
          campaign.deliveryMode === 'bulk'
            ? campaign.bulkConfig.field === 'to'
              ? emails
              : verifiedAccountEmail
              ? [verifiedAccountEmail]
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
        const tabId = await resolveAccountTabId(accountKey);
        if (tabId === null) {
          for (const r of batch) {
            await db.recipients.update(r.id, { sendStatus: 'pending' });
          }
          await this.retireAccountOrPauseCampaign(
            runner,
            campaign,
            `${getSupportedProvidersLabel()} tab for ${account?.email || accountKey} is unavailable. Reopen and resume.`,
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
            error: `Could not communicate with ${getBrowserDisplayName()} mail tab: ${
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

      // Handle critical account/rate-limit stops safely per account
      if (
        !result.ok &&
        (result.code === 'ACCOUNT_MISMATCH' ||
          result.code === 'NOT_LOGGED_IN' ||
          result.code === 'RATE_LIMITED')
      ) {
        for (const r of batch) {
          await db.recipients.update(r.id, { sendStatus: 'pending' });
        }
        await this.retireAccountOrPauseCampaign(
          runner,
          campaign,
          result.error || 'Paused for safety.',
        );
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
          await incrementAccountDailyCount(accountKey, batch.length);
        }
        await logActivity({
          campaignId: campaign.id,
          accountKey,
          recipientId: batch.length === 1 ? batch[0].id : undefined,
          level: 'info',
          message: `[${account?.email || accountKey}] ${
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
          message: `[${account?.email || accountKey}] Failed for ${runner.currentRecipientEmail}: ${result.error}`,
        });
      }

      await recomputeCampaignStats(campaign.id);

      const remaining = await db.recipients
        .where('[campaignId+sendStatus]')
        .equals([campaign.id, 'pending'])
        .count();

      if (remaining > 0 && !runner.stopped) {
        await this.scheduleNextTick(runner, campaign);
      } else if (!runner.stopped) {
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
