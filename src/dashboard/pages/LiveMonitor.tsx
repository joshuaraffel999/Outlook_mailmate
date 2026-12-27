import React, { useCallback, useEffect, useRef, useState } from 'react';
import Dexie from 'dexie';
import {
  ArrowLeft,
  Play,
  Pause,
  Square,
  RotateCcw,
  Download,
  ExternalLink,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type {
  ActivityLog,
  Campaign,
  LiveRunnerSnapshot,
  OutlookAccount,
  Recipient,
} from '../../shared/types';
import { db, exportRecipientsToCsv } from '../../shared/db';
import { formatDuration } from '../../shared/intervalPresets';
import { bgApi } from '../api';

interface LiveMonitorProps {
  campaignId: string;
  accounts: OutlookAccount[];
  runners: LiveRunnerSnapshot[];
  onBack: () => void;
}

const PAGE_SIZE = 50;

export const LiveMonitor: React.FC<LiveMonitorProps> = ({
  campaignId,
  accounts,
  runners,
  onBack,
}) => {
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [nowMs, setNowMs] = useState(Date.now());
  const [page, setPage] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const loadingRef = useRef(false);

  const loadData = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const [c, recs, activity] = await Promise.all([
        db.campaigns.get(campaignId),
        db.recipients
          .where('[campaignId+orderIndex]')
          .between([campaignId, Dexie.minKey], [campaignId, Dexie.maxKey])
          .toArray(),
        db.activityLogs.where('campaignId').equals(campaignId).reverse().limit(100).toArray(),
      ]);
      if (c) setCampaign(c);
      setRecipients(recs);
      setLogs(activity);
    } finally {
      loadingRef.current = false;
    }
  }, [campaignId]);

  const live = runners.find((r) => r.campaignId === campaignId);
  const isRunning = campaign?.status === 'running' || live?.status === 'running';

  // Initial load on mount / campaign change
  useEffect(() => {
    setPage(0);
    void loadData();
  }, [campaignId, loadData]);

  // Only poll IndexedDB while running (every 2.5s); stop completely once paused/stopped/completed!
  useEffect(() => {
    if (!isRunning) return;
    const dbPoll = setInterval(() => {
      if (!document.hidden) void loadData();
    }, 2500);
    const clockTick = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(dbPoll);
      clearInterval(clockTick);
    };
  }, [isRunning, loadData]);

  const account = accounts.find((a) => a.accountKey === campaign?.accountKey);

  const handleAction = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setActionError(null);
    const res = await fn();
    if (!res.ok && res.error) setActionError(res.error);
    await loadData();
  };

  const handleExportCsv = () => {
    if (!campaign) return;
    const csv = exportRecipientsToCsv(recipients);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${campaign.name.replace(/[^a-z0-9\-_]+/gi, '_')}_report.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!campaign) {
    return <div className="p-8 text-sm text-slate-500">Loading campaign monitor...</div>;
  }

  const nextSendAt = live?.nextSendAt ?? campaign.nextSendAt;
  const countdownSec = nextSendAt ? Math.max(0, Math.ceil((nextSendAt - nowMs) / 1000)) : 0;
  const total = recipients.length;
  const sent = recipients.filter((r) => r.sendStatus === 'sent').length;
  const failed = recipients.filter((r) => r.sendStatus === 'failed').length;
  const pending = recipients.filter(
    (r) => r.sendStatus === 'pending' || r.sendStatus === 'sending',
  ).length;
  const pct = total > 0 ? Math.round(((sent + failed) / total) * 100) : 0;

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRecipients = recipients.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" />
            Campaigns
          </button>
          <span className="text-slate-300">/</span>
          <h1 className="text-lg font-bold text-slate-900">{campaign.name}</h1>
          <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-slate-100 text-slate-700 uppercase">
            {campaign.status}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRunning ? (
            <button
              type="button"
              onClick={() => void handleAction(() => bgApi.pauseCampaign(campaign.id))}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 text-white hover:bg-amber-600"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause
            </button>
          ) : (
            pending > 0 && (
              <button
                type="button"
                onClick={() =>
                  void handleAction(() =>
                    campaign.status === 'paused'
                      ? bgApi.resumeCampaign(campaign.id)
                      : bgApi.startCampaign(campaign.id),
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
              >
                <Play className="w-3.5 h-3.5" />
                {campaign.status === 'paused' ? 'Resume' : 'Start'}
              </button>
            )
          )}

          {(isRunning || campaign.status === 'paused') && (
            <button
              type="button"
              onClick={() => void handleAction(() => bgApi.stopCampaign(campaign.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
            >
              <Square className="w-3.5 h-3.5" />
              Stop
            </button>
          )}

          {failed > 0 && !isRunning && (
            <button
              type="button"
              onClick={() => void handleAction(() => bgApi.retryFailed(campaign.id))}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Retry Failed ({failed})
            </button>
          )}

          {account && (
            <button
              type="button"
              onClick={() => void bgApi.reopenAccountTab(account.accountKey, true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              title="Open this Outlook account in a dedicated background window"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Dedicated BG Window
            </button>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {(actionError || campaign.lastError) && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs text-rose-800">
          {actionError || campaign.lastError}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Sent</div>
          <div className="text-2xl font-bold text-emerald-600">{sent}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Pending</div>
          <div className="text-2xl font-bold text-slate-800">{pending}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Failed</div>
          <div className="text-2xl font-bold text-rose-600">{failed}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500">Progress</div>
          <div className="text-2xl font-bold text-brand-600">{pct}%</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-3.5">
          <div className="text-[11px] text-slate-500 flex items-center gap-1">
            <Clock className="w-3 h-3" /> Next Send
          </div>
          <div className="text-lg font-bold text-slate-900 font-mono">
            {isRunning
              ? live?.currentPhase === 'waiting' && countdownSec > 0
                ? formatDuration(countdownSec)
                : live?.currentPhase || 'Working...'
              : '—'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Paginated Recipients Progress List */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-700">
            <span>Recipient Delivery Queue ({total})</span>
            {totalPages > 1 && (
              <div className="flex items-center gap-1.5 font-normal">
                <button
                  type="button"
                  disabled={safePage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="p-1 rounded border border-slate-200 bg-white disabled:opacity-40"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] text-slate-600">
                  Page {safePage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="p-1 rounded border border-slate-200 bg-white disabled:opacity-40"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
          <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-100 text-xs">
            {pageRecipients.map((r) => (
              <div key={r.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-slate-800 truncate">
                    {r.name ? `${r.name} <${r.email}>` : r.email}
                  </div>
                  {r.errorMessage && (
                    <div className="text-[11px] text-rose-600 truncate">{r.errorMessage}</div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {r.sentAt && (
                    <span className="text-[10px] text-slate-400">
                      {new Date(r.sentAt).toLocaleTimeString()}
                    </span>
                  )}
                  {r.sendStatus === 'sent' ? (
                    <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full font-medium">
                      <CheckCircle2 className="w-3 h-3" /> Sent
                    </span>
                  ) : r.sendStatus === 'failed' ? (
                    <span className="inline-flex items-center gap-1 text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full font-medium">
                      <XCircle className="w-3 h-3" /> Failed
                    </span>
                  ) : r.sendStatus === 'sending' ? (
                    <span className="inline-flex items-center gap-1 text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full font-medium">
                      <Loader2 className="w-3 h-3 animate-spin" /> Sending
                    </span>
                  ) : (
                    <span className="text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
                      Pending
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Live Activity Log */}
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
            Activity Log
          </div>
          <div className="max-h-[420px] overflow-y-auto p-3 space-y-2 text-[11px] font-mono">
            {logs.length === 0 ? (
              <div className="text-slate-400">No events logged yet.</div>
            ) : (
              logs.map((l) => (
                <div
                  key={l.id}
                  className={`p-2 rounded border ${
                    l.level === 'error'
                      ? 'bg-rose-50 border-rose-200 text-rose-800'
                      : l.level === 'warn'
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  <div className="text-[10px] opacity-70">
                    {new Date(l.timestamp).toLocaleTimeString()}
                  </div>
                  <div className="break-words">{l.message}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
