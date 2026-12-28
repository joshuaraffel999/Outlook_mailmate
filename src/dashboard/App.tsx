import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, Settings as SettingsIcon, LayoutList } from 'lucide-react';
import type { Campaign, LiveRunnerSnapshot, OutlookAccount } from '../shared/types';
import { db, deleteCampaignCascade, duplicateCampaign } from '../shared/db';
import { getAppDisplayName, isAllowedProviderForBuild } from '../shared/platform';
import { bgApi } from './api';
import { AccountBar } from './components/AccountBar';
import { CampaignList } from './pages/CampaignList';
import { CampaignWizard } from './pages/CampaignWizard';
import { LiveMonitor } from './pages/LiveMonitor';
import { Settings } from './pages/Settings';

type RouteView =
  | { name: 'list' }
  | { name: 'wizard'; campaignId: string | null }
  | { name: 'monitor'; campaignId: string }
  | { name: 'settings' };

function accountsSignature(list: OutlookAccount[]): string {
  return list.map((a) => `${a.accountKey}:${a.status}:${a.updatedAt}:${a.dailySentCount}`).join('|');
}

function campaignsSignature(list: Campaign[]): string {
  return list
    .map(
      (c) =>
        `${c.id}:${c.status}:${c.updatedAt}:${c.stats.sent}:${c.stats.failed}:${c.stats.pending}:${c.stats.total}`,
    )
    .join('|');
}

function runnersSignature(list: LiveRunnerSnapshot[]): string {
  return list
    .map(
      (r) =>
        `${r.campaignId}:${r.status}:${r.currentPhase}:${r.sent}:${r.failed}:${r.nextSendAt ?? 0}`,
    )
    .join('|');
}

export const App: React.FC = () => {
  const [view, setView] = useState<RouteView>({ name: 'list' });
  const [accounts, setAccounts] = useState<OutlookAccount[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [runners, setRunners] = useState<LiveRunnerSnapshot[]>([]);
  const [selectedAccountKey, setSelectedAccountKey] = useState<string>('ALL');
  const [refreshingAccounts, setRefreshingAccounts] = useState(false);

  const inFlightRef = useRef(false);
  const accSigRef = useRef('');
  const cmpSigRef = useRef('');
  const runSigRef = useRef('');

  const loadLocalData = useCallback(async (force = false) => {
    const [rawAccs, cmps] = await Promise.all([
      db.accounts.orderBy('updatedAt').reverse().toArray(),
      db.campaigns.orderBy('updatedAt').reverse().toArray(),
    ]);

    const accs = rawAccs.filter(
      (a) => isAllowedProviderForBuild(a.provider) && a.status === 'online',
    );

    const nextAccSig = accountsSignature(accs);
    if (force || nextAccSig !== accSigRef.current) {
      accSigRef.current = nextAccSig;
      setAccounts(accs);
      setSelectedAccountKey((prev) =>
        prev === 'ALL' || accs.some((a) => a.accountKey === prev) ? prev : 'ALL',
      );
    }

    const nextCmpSig = campaignsSignature(cmps);
    if (force || nextCmpSig !== cmpSigRef.current) {
      cmpSigRef.current = nextCmpSig;
      setCampaigns(cmps);
    }
  }, []);

  const refreshAccounts = useCallback(async () => {
    setRefreshingAccounts(true);
    try {
      const res = await bgApi.discoverAccounts();
      if (res.ok && res.accounts) {
        const onlineOnly = res.accounts.filter(
          (a) => isAllowedProviderForBuild(a.provider) && a.status === 'online',
        );
        accSigRef.current = accountsSignature(onlineOnly);
        setAccounts(onlineOnly);
        setSelectedAccountKey((prev) =>
          prev === 'ALL' || onlineOnly.some((a) => a.accountKey === prev) ? prev : 'ALL',
        );
      } else {
        await loadLocalData(true);
      }
    } catch {
      await loadLocalData(true);
    } finally {
      setRefreshingAccounts(false);
    }
  }, [loadLocalData]);

  const pollStatus = useCallback(async () => {
    if (inFlightRef.current || document.hidden) return;
    inFlightRef.current = true;
    try {
      const res = await bgApi.getLiveStatus();
      if (res.ok && res.runners) {
        const nextRunSig = runnersSignature(res.runners);
        if (nextRunSig !== runSigRef.current) {
          runSigRef.current = nextRunSig;
          setRunners(res.runners);
        }
      }
      await loadLocalData(false);
    } catch {
      // Background might be initializing
    } finally {
      inFlightRef.current = false;
    }
  }, [loadLocalData]);

  // Initial deep-link routing & one-time discovery
  useEffect(() => {
    document.title = `${getAppDisplayName()} — Campaign Manager`;
    const hash = window.location.hash.replace(/^#/, '');
    if (hash === 'settings') setView({ name: 'settings' });
    else if (hash.startsWith('monitor/')) {
      setView({ name: 'monitor', campaignId: hash.slice('monitor/'.length) });
    } else if (hash === 'new') {
      setView({ name: 'wizard', campaignId: null });
    }

    void refreshAccounts();
    void pollStatus();
  }, [refreshAccounts, pollStatus]);

  // Only poll when on Campaign List or Live Monitor (never interrupt CampaignWizard or Settings!)
  useEffect(() => {
    if (view.name === 'wizard' || view.name === 'settings') return;
    const timer = setInterval(() => void pollStatus(), 3000);
    return () => clearInterval(timer);
  }, [view.name, pollStatus]);

  const handleStartOrResume = async (campaign: Campaign) => {
    if (campaign.status === 'paused') {
      await bgApi.resumeCampaign(campaign.id);
    } else {
      await bgApi.startCampaign(campaign.id);
    }
    setView({ name: 'monitor', campaignId: campaign.id });
    await pollStatus();
  };

  const handlePause = async (campaignId: string) => {
    await bgApi.pauseCampaign(campaignId);
    await pollStatus();
  };

  const handleDuplicate = async (campaignId: string) => {
    const targetAcc = selectedAccountKey !== 'ALL' ? selectedAccountKey : undefined;
    await duplicateCampaign(campaignId, targetAcc);
    await loadLocalData(true);
  };

  const handleDelete = async (campaignId: string) => {
    if (!window.confirm('Delete this campaign and all its recipients & logs?')) return;
    await deleteCampaignCascade(campaignId);
    await loadLocalData(true);
  };

  const handleReopenTab = async (accountKey: string, dedicatedWindow = false) => {
    await bgApi.reopenAccountTab(accountKey, dedicatedWindow);
    setTimeout(() => void refreshAccounts(), 1500);
  };

  const handleCreateContainer = async (provider?: 'gmail' | 'zoho') => {
    const res = await bgApi.createOutlookContainer(undefined, provider);
    if (!res.ok && res.error) {
      window.alert(res.error);
      return;
    }
    setTimeout(() => void refreshAccounts(), 2500);
  };

  const handlePauseAll = async () => {
    await bgApi.pauseAllCampaigns();
    await pollStatus();
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Top Navbar */}
      <header className="bg-slate-900 text-white px-6 py-3 shadow-sm">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setView({ name: 'list' })}
            className="flex items-center gap-2.5 text-left"
          >
            <div className="w-8 h-8 rounded-lg bg-brand-500 flex items-center justify-center shadow-inner">
              <Mail className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="text-sm font-bold leading-tight">{getAppDisplayName()}</div>
              <div className="text-[11px] text-slate-400">
                Multi-Account Background Campaign Automation • XPIKI AI
              </div>
            </div>
          </button>

          <nav className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setView({ name: 'list' })}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                view.name === 'list' || view.name === 'wizard' || view.name === 'monitor'
                  ? 'bg-white/15 text-white'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              }`}
            >
              <LayoutList className="w-3.5 h-3.5" />
              Campaigns
            </button>
            <button
              type="button"
              onClick={() => setView({ name: 'settings' })}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                view.name === 'settings'
                  ? 'bg-white/15 text-white'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              }`}
            >
              <SettingsIcon className="w-3.5 h-3.5" />
              Settings & AI
            </button>
          </nav>
        </div>
      </header>

      {/* Multi-Account Bar */}
      <AccountBar
        accounts={accounts}
        runners={runners}
        selectedAccountKey={selectedAccountKey}
        onSelectAccount={setSelectedAccountKey}
        onRefresh={() => void refreshAccounts()}
        onCreateContainer={(p) => void handleCreateContainer(p)}
        onPauseAll={() => void handlePauseAll()}
        onReopenTab={(k, dedicated) => void handleReopenTab(k, dedicated)}
        refreshing={refreshingAccounts}
      />

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-6">
        {view.name === 'list' && (
          <CampaignList
            campaigns={campaigns}
            accounts={accounts}
            runners={runners}
            selectedAccountKey={selectedAccountKey}
            onCreateNew={() => setView({ name: 'wizard', campaignId: null })}
            onEdit={(id) => setView({ name: 'wizard', campaignId: id })}
            onOpenMonitor={(id) => setView({ name: 'monitor', campaignId: id })}
            onStartOrResume={(c) => void handleStartOrResume(c)}
            onPause={(id) => void handlePause(id)}
            onDuplicate={(id) => void handleDuplicate(id)}
            onDelete={(id) => void handleDelete(id)}
          />
        )}

        {view.name === 'wizard' && (
          <CampaignWizard
            campaignId={view.campaignId}
            accounts={accounts}
            defaultAccountKey={selectedAccountKey}
            onBack={() => {
              setView({ name: 'list' });
              void loadLocalData(true);
            }}
            onLaunched={(id) => {
              setView({ name: 'monitor', campaignId: id });
              void pollStatus();
            }}
          />
        )}

        {view.name === 'monitor' && (
          <LiveMonitor
            campaignId={view.campaignId}
            accounts={accounts}
            runners={runners}
            onBack={() => {
              setView({ name: 'list' });
              void loadLocalData(true);
            }}
          />
        )}

        {view.name === 'settings' && (
          <Settings accounts={accounts} onAccountsChanged={() => void loadLocalData(true)} />
        )}
      </main>
    </div>
  );
};
