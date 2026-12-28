import React, { useEffect, useState } from 'react';
import {
  Key,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Save,
  UserCircle,
  FlaskConical,
  Loader2,
  Bell,
} from 'lucide-react';
import type { AppSettings, OutlookAccount, SenderProfile, XPIKIModelInfo } from '../../shared/types';
import { loadSettings, saveSettings } from '../../shared/settings';
import {
  getBrowserDisplayName,
  getSupportedProvidersLabel,
  isChromeBuild,
} from '../../shared/platform';
import { db } from '../../shared/db';
import { bgApi } from '../api';

interface SettingsProps {
  accounts: OutlookAccount[];
  onAccountsChanged: () => void;
}

export const Settings: React.FC<SettingsProps> = ({ accounts, onAccountsChanged }) => {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [models, setModels] = useState<XPIKIModelInfo[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [loadingModels, setLoadingModels] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiStatus, setAiStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const [selectedProfileKey, setSelectedProfileKey] = useState<string>('');
  const [profileDraft, setProfileDraft] = useState<SenderProfile | null>(null);
  const [profileSaved, setProfileSaved] = useState(false);
  const [testingDraftKey, setTestingDraftKey] = useState<string | null>(null);
  const [draftTestMsg, setDraftTestMsg] = useState<string | null>(null);

  useEffect(() => {
    void loadSettings().then(setSettings);
  }, []);

  useEffect(() => {
    if (accounts.length > 0 && !selectedProfileKey) {
      setSelectedProfileKey(accounts[0].accountKey);
      setProfileDraft({ ...accounts[0].senderProfile });
    } else if (selectedProfileKey) {
      const found = accounts.find((a) => a.accountKey === selectedProfileKey);
      if (found && !profileDraft) {
        setProfileDraft({ ...found.senderProfile });
      }
    }
  }, [accounts, selectedProfileKey, profileDraft]);

  const handleSaveSettings = async () => {
    if (!settings) return;
    await saveSettings(settings);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2500);
  };

  const handleFetchModels = async () => {
    if (!settings) return;
    setLoadingModels(true);
    setAiStatus(null);
    try {
      const res = await bgApi.listXpikiModels(settings.ai.baseUrl, settings.ai.apiKey);
      if (res.ok && res.models) {
        setModels(res.models);
        setAiStatus({ ok: true, text: `Loaded ${res.models.length} models from XPIKI.` });
      } else {
        setAiStatus({ ok: false, text: res.error || 'Failed to fetch models.' });
      }
    } catch (err) {
      setAiStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTestAi = async () => {
    if (!settings) return;
    setTestingAi(true);
    setAiStatus(null);
    try {
      await saveSettings(settings);
      const res = await bgApi.testXpikiConnection(
        settings.ai.baseUrl,
        settings.ai.apiKey,
        settings.ai.defaultModel,
      );
      setAiStatus({ ok: res.ok, text: res.message });
    } catch (err) {
      setAiStatus({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingAi(false);
    }
  };

  const handleSwitchProfileAccount = (key: string) => {
    setSelectedProfileKey(key);
    const acc = accounts.find((a) => a.accountKey === key);
    if (acc) {
      setProfileDraft({ ...acc.senderProfile });
    }
    setProfileSaved(false);
    setDraftTestMsg(null);
  };

  const handleSaveProfile = async () => {
    if (!selectedProfileKey || !profileDraft) return;
    await db.accounts.update(selectedProfileKey, {
      senderProfile: profileDraft,
      updatedAt: Date.now(),
    });
    onAccountsChanged();
    setProfileSaved(true);
    setTimeout(() => setProfileSaved(false), 2500);
  };

  const handleTestBackgroundDraft = async (accountKey: string) => {
    setTestingDraftKey(accountKey);
    setDraftTestMsg(null);
    try {
      const res = await bgApi.testBackgroundDraft(accountKey);
      setDraftTestMsg(res.ok ? res.message || 'Background draft saved!' : res.error || 'Failed');
    } catch (err) {
      setDraftTestMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingDraftKey(null);
    }
  };

  if (!settings) {
    return <div className="p-8 text-sm text-slate-500">Loading settings...</div>;
  }

  const filteredModels = models.filter((m) =>
    m.id.toLowerCase().includes(modelSearch.trim().toLowerCase()),
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* XPIKI AI Configuration */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Key className="w-4 h-4 text-brand-600" />
              XPIKI AI Gateway (Tailor Mode)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pre-configured for <code>https://api.xpiki.com/v1</code> (300+ OpenAI-compatible
              models). Your API key is stored locally in Firefox only.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleSaveSettings()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
          >
            <Save className="w-3.5 h-3.5" />
            {savedNotice ? 'Saved!' : 'Save AI Settings'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">API Base URL</label>
            <input
              type="url"
              value={settings.ai.baseUrl}
              onChange={(e) =>
                setSettings({ ...settings, ai: { ...settings.ai, baseUrl: e.target.value } })
              }
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              XPIKI API Key (Bearer Token)
            </label>
            <input
              type="password"
              value={settings.ai.apiKey}
              onChange={(e) =>
                setSettings({ ...settings, ai: { ...settings.ai, apiKey: e.target.value } })
              }
              placeholder="sk-..."
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Default Model ID
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={settings.ai.defaultModel}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    ai: { ...settings.ai, defaultModel: e.target.value },
                  })
                }
                placeholder="gpt-4o-mini"
                className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
              />
              <button
                type="button"
                disabled={loadingModels || !settings.ai.apiKey.trim()}
                onClick={() => void handleFetchModels()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`} />
                Load Models
              </button>
              <button
                type="button"
                disabled={testingAi || !settings.ai.apiKey.trim()}
                onClick={() => void handleTestAi()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100 disabled:opacity-50"
              >
                {testingAi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Test'}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Creativity (Temperature: {settings.ai.temperature})
            </label>
            <input
              type="range"
              min={0}
              max={1.2}
              step={0.1}
              value={settings.ai.temperature}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  ai: { ...settings.ai, temperature: Number(e.target.value) },
                })
              }
              className="w-full accent-brand-600 mt-2"
            />
          </div>
        </div>

        {models.length > 0 && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">
                Available XPIKI Models ({filteredModels.length})
              </span>
              <input
                type="text"
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="Filter models (e.g. gpt, claude, gemini, deepseek)..."
                className="w-64 border border-slate-300 rounded-md px-2.5 py-1 text-xs bg-white"
              />
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
              {filteredModels.slice(0, 80).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() =>
                    setSettings({ ...settings, ai: { ...settings.ai, defaultModel: m.id } })
                  }
                  className={`px-2 py-1 rounded text-[11px] font-mono border ${
                    settings.ai.defaultModel === m.id
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:border-brand-400'
                  }`}
                >
                  {m.id}
                </button>
              ))}
            </div>
          </div>
        )}

        {aiStatus && (
          <div
            className={`text-xs rounded-lg p-3 flex items-center gap-2 border ${
              aiStatus.ok
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {aiStatus.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{aiStatus.text}</span>
          </div>
        )}

        <div className="pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              GitHub Personal Access Token (optional — 5,000 req/hr vs 60/hr)
            </label>
            <input
              type="password"
              value={settings.github?.personalAccessToken ?? ''}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  github: { personalAccessToken: e.target.value },
                })
              }
              placeholder="ghp_... (read-only public_repo or fine-grained token)"
              className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Max Concurrent {getSupportedProvidersLabel()} Accounts (
              {settings.behavior.maxConcurrentAccounts ?? 10})
            </label>
            <input
              type="range"
              min={1}
              max={20}
              step={1}
              value={settings.behavior.maxConcurrentAccounts ?? 10}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  behavior: {
                    ...settings.behavior,
                    maxConcurrentAccounts: Number(e.target.value),
                  },
                })
              }
              className="w-full accent-brand-600 mt-1.5"
            />
            <div className="flex justify-between text-[10px] text-slate-400">
              <span>1</span>
              <span>5</span>
              <span>10 (Recommended)</span>
              <span>20</span>
            </div>
          </div>
        </div>

        <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.behavior.notificationsEnabled}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  behavior: { ...settings.behavior, notificationsEnabled: e.target.checked },
                })
              }
            />
            <Bell className="w-3.5 h-3.5 text-slate-500" />
            <span>
              Show desktop notifications when background campaigns finish or need attention
            </span>
          </label>
        </div>
      </div>

      {/* Per-Account Sender Profiles & Background Verification */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <UserCircle className="w-4 h-4 text-brand-600" />
              Per-Account Contact Profiles
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Each {getSupportedProvidersLabel()} account has its own {'{{my_name}}'},{' '}
              {'{{my_phone}}'}, {'{{my_email}}'}, and {'{{my_signature}}'}.
            </p>
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-4">
            {isChromeBuild() ? (
              <>
                No {getSupportedProvidersLabel()} accounts detected yet. Open Gmail or Zoho Mail in{' '}
                {getBrowserDisplayName()} tabs and click <strong>Scan Tabs</strong> in the top bar.
              </>
            ) : (
              <>
                No Outlook accounts detected yet. Open Outlook Web in Firefox (in one or more
                Multi-Account Containers) and click <strong>Scan Tabs</strong> in the top bar.
              </>
            )}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {accounts.map((acc) => (
                <button
                  key={acc.accountKey}
                  type="button"
                  onClick={() => handleSwitchProfileAccount(acc.accountKey)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                    selectedProfileKey === acc.accountKey
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  [{acc.containerName}] {acc.email}
                </button>
              ))}
            </div>

            {profileDraft && (
              <div className="space-y-3 pt-2">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      My Name ({'{{my_name}}'})
                    </label>
                    <input
                      type="text"
                      value={profileDraft.name}
                      onChange={(e) => setProfileDraft({ ...profileDraft, name: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      My Email ({'{{my_email}}'})
                    </label>
                    <input
                      type="email"
                      value={profileDraft.email}
                      onChange={(e) => setProfileDraft({ ...profileDraft, email: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      My Phone ({'{{my_phone}}'})
                    </label>
                    <input
                      type="text"
                      value={profileDraft.phone}
                      onChange={(e) => setProfileDraft({ ...profileDraft, phone: e.target.value })}
                      placeholder="+1 (555) 123-4567"
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      My Title / Role ({'{{my_title}}'})
                    </label>
                    <input
                      type="text"
                      value={profileDraft.title}
                      onChange={(e) => setProfileDraft({ ...profileDraft, title: e.target.value })}
                      placeholder="Account Executive"
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      My Company ({'{{my_company}}'})
                    </label>
                    <input
                      type="text"
                      value={profileDraft.company}
                      onChange={(e) =>
                        setProfileDraft({ ...profileDraft, company: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      My Signature ({'{{my_signature}}'})
                    </label>
                    <textarea
                      rows={3}
                      value={profileDraft.signature}
                      onChange={(e) =>
                        setProfileDraft({ ...profileDraft, signature: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <button
                    type="button"
                    disabled={testingDraftKey === selectedProfileKey}
                    onClick={() => void handleTestBackgroundDraft(selectedProfileKey)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {testingDraftKey === selectedProfileKey ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FlaskConical className="w-3.5 h-3.5 text-brand-600" />
                    )}
                    Test Background Draft (Without Focusing Tab)
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSaveProfile()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {profileSaved ? 'Profile Saved!' : 'Save Account Profile'}
                  </button>
                </div>

                {draftTestMsg && (
                  <div className="text-xs bg-slate-100 border border-slate-200 rounded-lg px-3 py-2 text-slate-700">
                    {draftTestMsg}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
