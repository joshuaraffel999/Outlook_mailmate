import React, { useCallback, useEffect, useState } from 'react';
import { Mail, Settings as SettingsIcon, LayoutList } from 'lucide-react';
import type { Campaign, LiveRunnerSnapshot, OutlookAccount } from '../shared/types';
import { db, deleteCampaignCascade, duplicateCampaign } from '../shared/db';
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

export const App: React.FC = () => {
  const [view, setView] = useState<RouteView>({ name: 'list' });
  const [accounts, setAccounts] = useState<OutlookAccount[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [runners, setRunners] = useState<LiveRunnerSnapshot[]>([]);
  const [selectedAccountKey, setSelectedAccountKey] = useState<string>('ALL');
  const [refreshingAccounts, setRefreshingAccounts] = useState(false);

  const loadLocalData = useCallback(async () => {
    const [accs, cmps] = await Promise.all([
      db.accounts.orderBy('updatedAt').reverse().toArray(),
      db.campaigns.orderBy('updatedAt').reverse().toArray(),
    ]);
    setAccounts(accs);
    setCampaigns(cmps);
  }, []);

  const refreshAccounts = useCallback(async () => {
    setRefreshingAccounts(true);
    try {
      const res = await bgApi.discoverAccounts();
      if (res.ok && res.accounts) {
        setAccounts(res.accounts);
      } else {
        await loadLocalData();
      }
    } catch {
      await loadLocalData();
    } finally {
      setRefreshingAccounts(false);
    }
  }, [loadLocalData]);

  const pollStatus = useCallback(async () => {
    try {
      const res = await bgApi.getLiveStatus();
      if (res.ok && res.runners) {
        setRunners(res.runners);
      }
    } catch {
      // Background might be initializing
    }
    await loadLocalData();
  }, [loadLocalData]);

  useEffect(() => {
    // Support deep link hash from Popup (e.g. #monitor/cmp_123 or #settings)
    const hash = window.location.hash.replace(/^#/, '');
    if (hash === 'settings') setView({ name: 'settings' });
    else if (hash.startsWith('monitor/')) {
      setView({ name: 'monitor', campaignId: hash.slice('monitor/'.length) });
    } else if (hash === 'new') {
      setView({ name: 'wizard', campaignId: null });
    }

    void refreshAccounts();
    void pollStatus();
    const timer = setInterval(() => void pollStatus(), 2500);
    return () => clearInterval(timer);
  }, [refreshAccounts, pollStatus]);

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
    await loadLocalData();
  };

  const handleDelete = async (campaignId: string) => {
    if (!window.confirm('Delete this campaign and all its recipients & logs?')) return;
    await deleteCampaignCascade(campaignId);
    await loadLocalData();
  };

  const handleReopenTab = async (accountKey: string, dedicatedWindow = false) => {
    await bgApi.reopenAccountTab(accountKey, dedicatedWindow);
    setTimeout(() => void refreshAccounts(), 1500);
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
              <div className="text-sm font-bold leading-tight">MailMate for Outlook</div>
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
              void loadLocalData();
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
              void loadLocalData();
            }}
          />
        )}

        {view.name === 'settings' && (
          <Settings accounts={accounts} onAccountsChanged={() => void loadLocalData()} />
        )}
      </main>
    </div>
  );
};
