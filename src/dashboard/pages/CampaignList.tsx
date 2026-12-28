import React from 'react';
import {
  Plus,
  Play,
  Pause,
  Edit3,
  Copy,
  Trash2,
  Activity,
  Sparkles,
  FileText,
  Users,
  User,
  Clock,
} from 'lucide-react';
import type { Campaign, LiveRunnerSnapshot, OutlookAccount } from '../../shared/types';
import { formatDuration } from '../../shared/intervalPresets';
import { getSupportedProvidersLabel } from '../../shared/platform';

interface CampaignListProps {
  campaigns: Campaign[];
  accounts: OutlookAccount[];
  runners: LiveRunnerSnapshot[];
  selectedAccountKey: string;
  onCreateNew: () => void;
  onEdit: (campaignId: string) => void;
  onOpenMonitor: (campaignId: string) => void;
  onStartOrResume: (campaign: Campaign) => void;
  onPause: (campaignId: string) => void;
  onDuplicate: (campaignId: string) => void;
  onDelete: (campaignId: string) => void;
}

const STATUS_BADGE: Record<Campaign['status'], string> = {
  draft: 'bg-slate-100 text-slate-700',
  running: 'bg-emerald-100 text-emerald-800',
  paused: 'bg-amber-100 text-amber-800',
  completed: 'bg-blue-100 text-blue-800',
  stopped: 'bg-rose-100 text-rose-800',
};

export const CampaignList: React.FC<CampaignListProps> = ({
  campaigns,
  accounts,
  runners,
  selectedAccountKey,
  onCreateNew,
  onEdit,
  onOpenMonitor,
  onStartOrResume,
  onPause,
  onDuplicate,
  onDelete,
}) => {
  const accountMap = new Map(accounts.map((a) => [a.accountKey, a]));
  const runnerByCampaign = new Map(runners.map((r) => [r.campaignId, r]));

  const visible =
    selectedAccountKey === 'ALL'
      ? campaigns
      : campaigns.filter((c) => {
          if (c.accountKey === selectedAccountKey) return true;
          return Array.isArray(c.accountKeys) && c.accountKeys.includes(selectedAccountKey);
        });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Campaigns</h1>
          <p className="text-xs text-slate-500">
            Start a new campaign or continue an existing one. Each {getSupportedProvidersLabel()}{' '}
            account runs in its own isolated background queue.
          </p>
        </div>
        <button
          type="button"
          onClick={onCreateNew}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700 shadow-sm"
        >
          <Plus className="w-4 h-4" />
          New Campaign
        </button>
      </div>

      {visible.length === 0 ? (
        <div className="bg-white rounded-xl border border-dashed border-slate-300 p-12 text-center space-y-3">
          <div className="text-base font-semibold text-slate-800">No campaigns yet</div>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Create your first campaign, pick a {getSupportedProvidersLabel()} account, import
            contacts from Excel/CSV or resumes, choose Normal or Tailor Mode, and let MailMate send
            in the background.
          </p>
          <button
            type="button"
            onClick={onCreateNew}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
          >
            <Plus className="w-4 h-4" />
            Create First Campaign
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {visible.map((c) => {
            const acc = accountMap.get(c.accountKey);
            const live = runnerByCampaign.get(c.id);
            const isRunning = c.status === 'running' || live?.status === 'running';
            const total = c.stats.total || 0;
            const sent = live?.sent ?? c.stats.sent;
            const failed = live?.failed ?? c.stats.failed;
            const pct = total > 0 ? Math.round(((sent + failed) / total) * 100) : 0;

            return (
              <div
                key={c.id}
                className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 hover:border-slate-300 transition"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900 truncate">{c.name}</h3>
                      <span
                        className={`px-2 py-0.5 text-[11px] font-semibold rounded-full uppercase ${
                          STATUS_BADGE[c.status]
                        }`}
                      >
                        {c.status}
                      </span>
                      {c.scheduleConfig.dryRunMode !== 'off' && (
                        <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-amber-100 text-amber-800">
                          {c.scheduleConfig.dryRunMode === 'save_draft'
                            ? 'Draft-Only Mode'
                            : 'Simulate Mode'}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                        {Array.isArray(c.accountKeys) && c.accountKeys.length > 1 ? (
                          <>Account Pool ({c.accountKeys.length} Outlook accounts)</>
                        ) : (
                          <>
                            Account:{' '}
                            {acc
                              ? `[${acc.containerName}] ${acc.email}`
                              : c.accountKey || 'Unassigned'}
                          </>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        {c.composeMode === 'tailor' ? (
                          <>
                            <Sparkles className="w-3.5 h-3.5 text-brand-600" /> Tailor Mode (XPIKI)
                          </>
                        ) : (
                          <>
                            <FileText className="w-3.5 h-3.5 text-slate-400" /> Normal Mode
                          </>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        {c.deliveryMode === 'bulk' ? (
                          <>
                            <Users className="w-3.5 h-3.5 text-slate-400" /> Bulk (
                            {c.bulkConfig.field.toUpperCase()} ×{c.bulkConfig.batchSize})
                          </>
                        ) : (
                          <>
                            <User className="w-3.5 h-3.5 text-slate-400" /> Individual 1-to-1
                          </>
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {formatDuration(c.scheduleConfig.mainIntervalSec)}{' '}
                        {c.scheduleConfig.randomEnabled
                          ? `(±${c.scheduleConfig.jitterPercent}% random)`
                          : '(fixed)'}
                      </span>
                    </div>

                    {c.lastError && (
                      <div className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded px-2 py-1 inline-block">
                        {c.lastError}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {isRunning ? (
                      <button
                        type="button"
                        onClick={() => onPause(c.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-500 text-white hover:bg-amber-600"
                      >
                        <Pause className="w-3.5 h-3.5" />
                        Pause
                      </button>
                    ) : (
                      c.status !== 'completed' && (
                        <button
                          type="button"
                          onClick={() => onStartOrResume(c)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                        >
                          <Play className="w-3.5 h-3.5" />
                          {c.status === 'paused' || c.status === 'stopped' ? 'Resume' : 'Start'}
                        </button>
                      )
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenMonitor(c.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    >
                      <Activity className="w-3.5 h-3.5 text-brand-600" />
                      Monitor
                    </button>

                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => onEdit(c.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Edit
                    </button>

                    <button
                      type="button"
                      onClick={() => onDuplicate(c.id)}
                      className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg border border-slate-200 bg-white"
                      title="Duplicate campaign"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => onDelete(c.id)}
                      className="p-1.5 text-slate-500 hover:text-rose-600 rounded-lg border border-slate-200 bg-white disabled:opacity-40"
                      title="Delete campaign"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="mt-3 pt-3 border-t border-slate-100">
                  <div className="flex items-center justify-between text-[11px] text-slate-600 mb-1">
                    <span>
                      Sent: <strong className="text-emerald-700">{sent}</strong> • Pending:{' '}
                      <strong>{Math.max(0, total - sent - failed)}</strong>
                      {failed > 0 && (
                        <>
                          {' '}
                          • Failed: <strong className="text-rose-600">{failed}</strong>
                        </>
                      )}{' '}
                      • Total: <strong>{total}</strong>
                    </span>
                    <span className="font-mono">{pct}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-brand-600 transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
