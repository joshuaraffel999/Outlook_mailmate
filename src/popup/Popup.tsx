import React, { useEffect, useState } from 'react';
import {
  Mail,
  ExternalLink,
  Plus,
  Settings as SettingsIcon,
  Pause,
  Play,
  RefreshCw,
  CheckCircle2,
  CircleOff,
} from 'lucide-react';
import type { LiveRunnerSnapshot, OutlookAccount } from '../shared/types';
import { formatDuration } from '../shared/intervalPresets';
import { getAppDisplayName, getSupportedProvidersLabel } from '../shared/platform';
import { bgApi } from '../dashboard/api';

export const Popup: React.FC = () => {
  const [accounts, setAccounts] = useState<OutlookAccount[]>([]);
  const [runners, setRunners] = useState<LiveRunnerSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [nowMs, setNowMs] = useState(Date.now());

  const refresh = async () => {
    setLoading(true);
    try {
      const [accRes, statusRes] = await Promise.all([
        bgApi.discoverAccounts(),
        bgApi.getLiveStatus(),
      ]);
      if (accRes.ok && accRes.accounts) setAccounts(accRes.accounts);
      if (statusRes.ok && statusRes.runners) setRunners(statusRes.runners);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      setNowMs(Date.now());
      void bgApi.getLiveStatus().then((r) => {
        if (r.ok && r.runners) setRunners(r.runners);
      });
    }, 1500);
    return () => clearInterval(t);
  }, []);

  const openDash = async (hash?: string) => {
    await bgApi.openDashboard(hash);
    window.close();
  };

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-brand-600 flex items-center justify-center">
            <Mail className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="text-sm font-bold text-slate-900">{getAppDisplayName()}</div>
            <div className="text-[11px] text-slate-500">Multi-Account Background Sender</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
          title={`Scan ${getSupportedProvidersLabel()} Tabs`}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => void openDash()}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open Manager
        </button>
        <button
          type="button"
          onClick={() => void openDash('new')}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
        >
          <Plus className="w-3.5 h-3.5" />
          New Campaign
        </button>
      </div>

      {/* Active Background Campaigns */}
      <div className="space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Active Background Queues ({runners.length})
        </div>
        {runners.length === 0 ? (
          <div className="text-xs text-slate-500 bg-white border border-slate-200 rounded-lg p-3">
            No campaigns actively sending right now.
          </div>
        ) : (
          <div className="space-y-2">
            {runners.map((r) => {
              const countdown = r.nextSendAt
                ? Math.max(0, Math.ceil((r.nextSendAt - nowMs) / 1000))
                : 0;
              return (
                <div
                  key={r.campaignId}
                  className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void openDash(`monitor/${r.campaignId}`)}
                      className="text-xs font-semibold text-brand-700 hover:underline truncate"
                    >
                      {r.campaignName}
                    </button>
                    {r.status === 'running' ? (
                      <button
                        type="button"
                        onClick={() => void bgApi.pauseCampaign(r.campaignId)}
                        className="p-1 rounded bg-amber-100 text-amber-700 hover:bg-amber-200"
                        title="Pause"
                      >
                        <Pause className="w-3 h-3" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void bgApi.resumeCampaign(r.campaignId)}
                        className="p-1 rounded bg-emerald-100 text-emerald-700 hover:bg-emerald-200"
                        title="Resume"
                      >
                        <Play className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      Sent {r.sent}/{r.total}
                    </span>
                    <span className="font-mono">
                      {r.currentPhase === 'waiting' && countdown > 0
                        ? `Next in ${formatDuration(countdown)}`
                        : r.currentPhase}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Connected Mail Accounts */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          Detected {getSupportedProvidersLabel()} Accounts ({accounts.length})
        </div>
        {accounts.length === 0 ? (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
            Open {getSupportedProvidersLabel()} in browser tabs to connect accounts.
          </div>
        ) : (
          <div className="space-y-1 max-h-36 overflow-y-auto">
            {accounts.map((a) => (
              <div
                key={a.accountKey}
                className="flex items-center justify-between bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-slate-800 truncate">{a.email}</div>
                  <div className="text-[10px] text-slate-500">{a.containerName}</div>
                </div>
                {a.status === 'online' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                ) : (
                  <CircleOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="pt-2 border-t border-slate-200 flex justify-end">
        <button
          type="button"
          onClick={() => void openDash('settings')}
          className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"
        >
          <SettingsIcon className="w-3.5 h-3.5" />
          XPIKI AI & Account Settings
        </button>
      </div>
    </div>
  );
};
