import React from 'react';
import {
  RefreshCw,
  Mail,
  ExternalLink,
  Layers,
  CheckCircle2,
  AlertCircle,
  CircleOff,
  Plus,
  PauseCircle,
} from 'lucide-react';
import type { LiveRunnerSnapshot, OutlookAccount } from '../../shared/types';
import { getSupportedProvidersLabel, isChromeBuild } from '../../shared/platform';

interface AccountBarProps {
  accounts: OutlookAccount[];
  runners: LiveRunnerSnapshot[];
  selectedAccountKey: string; // 'ALL' or specific accountKey
  onSelectAccount: (key: string) => void;
  onRefresh: () => void;
  onCreateContainer: (provider?: 'gmail' | 'zoho') => void;
  onPauseAll: () => void;
  onReopenTab: (accountKey: string, dedicatedWindow?: boolean) => void;
  refreshing: boolean;
}

const CONTAINER_COLOR_DOT: Record<string, string> = {
  blue: 'bg-blue-500',
  turquoise: 'bg-teal-500',
  green: 'bg-emerald-500',
  yellow: 'bg-amber-400',
  orange: 'bg-orange-500',
  red: 'bg-rose-500',
  pink: 'bg-pink-500',
  purple: 'bg-purple-500',
  toolbar: 'bg-slate-400',
};

export const AccountBar: React.FC<AccountBarProps> = ({
  accounts,
  runners,
  selectedAccountKey,
  onSelectAccount,
  onRefresh,
  onCreateContainer,
  onPauseAll,
  onReopenTab,
  refreshing,
}) => {
  const runnerByAccount = new Map(runners.map((r) => [r.accountKey, r]));
  const activeCount = runners.filter((r) => r.status === 'running').length;
  const chrome = isChromeBuild();
  const providersLabel = getSupportedProvidersLabel();

  return (
    <div className="bg-white border-b border-slate-200 px-6 py-3">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mr-1">
            <Layers className="w-3.5 h-3.5" />
            {providersLabel} Accounts
          </span>

          <button
            onClick={() => onSelectAccount('ALL')}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition ${
              selectedAccountKey === 'ALL'
                ? 'bg-brand-600 text-white border-brand-600 shadow-sm'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            All Accounts ({accounts.length})
          </button>

          {accounts.map((acc) => {
            const activeRunner = runnerByAccount.get(acc.accountKey);
            const isSelected = selectedAccountKey === acc.accountKey;
            const dotClass = CONTAINER_COLOR_DOT[acc.containerColor] ?? 'bg-slate-400';

            return (
              <div
                key={acc.accountKey}
                className={`inline-flex items-center gap-1.5 pl-2.5 pr-2 py-1 rounded-full text-xs border transition ${
                  isSelected
                    ? 'bg-brand-50 text-brand-800 border-brand-400 ring-1 ring-brand-200'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300'
                }`}
              >
                <button
                  onClick={() => onSelectAccount(acc.accountKey)}
                  className="inline-flex items-center gap-1.5 font-medium"
                  title={`${acc.containerName} • ${acc.email} (${acc.origin})`}
                >
                  <span className={`w-2 h-2 rounded-full ${dotClass}`} />
                  <span className="text-[11px] text-slate-500 font-normal">
                    {acc.containerName}
                  </span>
                  <span className="max-w-[180px] truncate">{acc.email}</span>
                  {acc.status === 'online' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                  ) : acc.status === 'needs_login' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                  ) : (
                    <CircleOff className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  {activeRunner && activeRunner.status === 'running' && (
                    <span className="ml-1 px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-700 rounded-full animate-pulse">
                      Sending {activeRunner.sent}/{activeRunner.total}
                    </span>
                  )}
                </button>

                {acc.status !== 'online' && (
                  <button
                    onClick={() => onReopenTab(acc.accountKey, false)}
                    className="ml-1 p-0.5 text-brand-600 hover:text-brand-800"
                    title={`Reopen ${acc.email} in background (${acc.containerName})`}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}

          {accounts.length === 0 && (
            <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-full flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5" />
              {chrome
                ? 'Open Gmail or Zoho Mail in Chrome tabs, then click Scan Tabs'
                : 'Open Outlook Web in Firefox tabs/containers, or click + New Container'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {activeCount > 0 && (
            <button
              onClick={onPauseAll}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
              title="Pause all concurrently running mail accounts"
            >
              <PauseCircle className="w-3.5 h-3.5" />
              Pause All ({activeCount})
            </button>
          )}

          {chrome ? (
            <>
              <button
                onClick={() => onCreateContainer('gmail')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                title="Open another Gmail account in a new tab"
              >
                <Plus className="w-3.5 h-3.5" />
                Gmail
              </button>
              <button
                onClick={() => onCreateContainer('zoho')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-orange-200 bg-orange-50 text-orange-700 hover:bg-orange-100"
                title="Open Zoho Mail in a new tab"
              >
                <Plus className="w-3.5 h-3.5" />
                Zoho
              </button>
            </>
          ) : (
            <button
              onClick={() => onCreateContainer()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100"
              title="Create a new isolated Firefox Multi-Account Container and open Outlook Mail in it"
            >
              <Plus className="w-3.5 h-3.5" />
              New Container
            </button>
          )}

          <button
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Scan Tabs
          </button>
        </div>
      </div>
    </div>
  );
};
