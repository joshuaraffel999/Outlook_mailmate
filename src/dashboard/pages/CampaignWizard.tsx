import React, { useEffect, useRef, useState } from 'react';
import Dexie from 'dexie';
import {
  ArrowLeft,
  ArrowRight,
  Play,
  Save,
  Sparkles,
  FileText,
  CheckCircle2,
  AlertCircle,
  Users,
} from 'lucide-react';
import type {
  AppSettings,
  Campaign,
  OutlookAccount,
  Recipient,
} from '../../shared/types';
import { createId, db, recomputeCampaignStats } from '../../shared/db';
import { loadSettings, saveSettings } from '../../shared/settings';
import { getSupportedProvidersLabel } from '../../shared/platform';
import type { ExtractedContact } from '../../shared/parsers';
import { DEFAULT_GITHUB_OPTIONS } from '../../background/githubClient';
import { RecipientImporter } from '../components/RecipientImporter';
import { RecipientTable } from '../components/RecipientTable';
import { NormalComposer } from '../components/NormalComposer';
import { TailorComposer } from '../components/TailorComposer';
import { ScheduleConfigurator } from '../components/ScheduleConfigurator';
import { bgApi } from '../api';

interface CampaignWizardProps {
  campaignId: string | null; // null = create new
  accounts: OutlookAccount[];
  defaultAccountKey: string;
  onBack: () => void;
  onLaunched: (campaignId: string) => void;
}

const STEPS = [
  { id: 0, title: '1. Account & Mode' },
  { id: 1, title: '2. Recipients & Bios' },
  { id: 2, title: '3. Compose Email' },
  { id: 3, title: '4. Interval & Bulk' },
  { id: 4, title: '5. Review & Start' },
];

export const CampaignWizard: React.FC<CampaignWizardProps> = ({
  campaignId,
  accounts,
  defaultAccountKey,
  onBack,
  onLaunched,
}) => {
  const [step, setStep] = useState(0);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [generatingAll, setGeneratingAll] = useState(false);
  const [generatingId, setGeneratingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const initKey = campaignId ?? '__NEW__';
    if (initializedKeyRef.current === initKey) {
      return;
    }
    initializedKeyRef.current = initKey;

    let active = true;
    const init = async () => {
      const s = await loadSettings();
      if (!active) return;
      setSettings(s);

      if (campaignId) {
        const [existing, existingRecs] = await Promise.all([
          db.campaigns.get(campaignId),
          db.recipients
            .where('[campaignId+orderIndex]')
            .between([campaignId, Dexie.minKey], [campaignId, Dexie.maxKey])
            .toArray(),
        ]);
        if (active && existing) {
          setCampaign(existing);
          setRecipients(existingRecs);
          return;
        }
      }

      const matchedDefaultAccount =
        defaultAccountKey !== 'ALL'
          ? accounts.find((a) => a.accountKey === defaultAccountKey)
          : undefined;
      const initialAccount = matchedDefaultAccount?.accountKey || accounts[0]?.accountKey || '';

      const now = Date.now();
      const fresh: Campaign = {
        id: createId('cmp'),
        accountKey: initialAccount,
        accountKeys: initialAccount ? [initialAccount] : [],
        name: `Campaign ${new Date().toLocaleDateString()}`,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        deliveryMode: 'individual',
        bulkConfig: { field: 'bcc', batchSize: 25 },
        composeMode: 'normal',
        normalTemplate: {
          subject: 'Hello {{first_name|there}}',
          body: 'Hi {{name|there}},\n\n\n\nBest regards,\n{{my_name}}\n{{my_phone}}',
        },
        tailorConfig: {
          masterSubject: 'Quick note for {{first_name|you}}',
          masterBody:
            'Hi {{name|there}},\n\nI came across your background and wanted to connect...\n\nBest,\n{{my_name}}\n{{my_phone}}',
          instructions: '',
          additionalPrompt: '',
          tailorWithoutBio: false,
          githubOptions: { ...DEFAULT_GITHUB_OPTIONS },
          executionMode: 'review_first',
        },
        scheduleConfig: { ...s.defaultSchedule },
        stats: { total: 0, pending: 0, sent: 0, failed: 0, skipped: 0 },
      };

      await db.campaigns.put(fresh);
      if (active) {
        setCampaign(fresh);
        setRecipients([]);
      }
    };
    void init();
    return () => {
      active = false;
    };
    // Intentionally exclude `accounts` so 2.5s polling never resets a new campaign or wipes recipients
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId]);

  // If accounts appear after the wizard opened with an empty accountKey, bind gently without resetting
  useEffect(() => {
    if (!campaign || campaign.accountKey || accounts.length === 0) return;
    const matched =
      defaultAccountKey !== 'ALL'
        ? accounts.find((a) => a.accountKey === defaultAccountKey)
        : undefined;
    const picked = matched?.accountKey || accounts[0]?.accountKey || '';
    if (!picked) return;
    const updated = { ...campaign, accountKey: picked, updatedAt: Date.now() };
    setCampaign(updated);
    void db.campaigns.put(updated);
  }, [accounts, campaign, defaultAccountKey]);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCampaignRef = useRef<Campaign | null>(null);

  const flushCampaignSave = async (override?: Campaign) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const target = override ?? pendingCampaignRef.current;
    pendingCampaignRef.current = null;
    if (target) {
      await db.campaigns.put(target);
    }
  };

  useEffect(() => {
    return () => {
      void flushCampaignSave();
    };
  }, []);

  const persistCampaign = (next: Campaign, immediate = false) => {
    const updated = { ...next, updatedAt: Date.now() };
    setCampaign(updated);
    pendingCampaignRef.current = updated;

    if (immediate) {
      return flushCampaignSave(updated);
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      void flushCampaignSave();
    }, 350);
    return Promise.resolve();
  };

  const handleImportContacts = async (contacts: ExtractedContact[]) => {
    if (!campaign) return;
    const existingEmails = new Set(recipients.map((r) => r.email.toLowerCase()));
    let nextIdx = recipients.length;
    const toAdd: Recipient[] = [];

    for (const c of contacts) {
      const emailLower = c.email.trim().toLowerCase();
      // If email already exists and new contact has bioText or githubUrl, merge cleanly instead of duplicating
      if (emailLower && existingEmails.has(emailLower)) {
        const match = recipients.find((r) => r.email.toLowerCase() === emailLower);
        if (match) {
          const patch: Partial<Recipient> = {};
          if (c.bioText && !match.bioText) {
            patch.bioText = c.bioText;
            patch.sourceFileName = c.sourceFileName || match.sourceFileName;
          }
          if (c.githubUrl && !match.githubUrl) {
            patch.githubUrl = c.githubUrl;
            patch.githubStatus = 'none';
          }
          if (Object.keys(patch).length > 0) {
            await db.recipients.update(match.id, patch);
          }
        }
        continue;
      }
      if (emailLower) existingEmails.add(emailLower);

      toAdd.push({
        id: createId('rcp'),
        campaignId: campaign.id,
        email: c.email,
        name: c.name,
        bioText: c.bioText,
        githubUrl: c.githubUrl,
        githubStatus: c.githubUrl ? 'none' : undefined,
        sourceFileName: c.sourceFileName,
        customFields: c.customFields,
        tailorStatus: 'none',
        sendStatus: 'pending',
        attempts: 0,
        orderIndex: nextIdx++,
      });
    }

    if (toAdd.length > 0) {
      await db.recipients.bulkAdd(toAdd);
    }
    const freshList = await db.recipients
      .where('campaignId')
      .equals(campaign.id)
      .sortBy('orderIndex');
    setRecipients(freshList);
    const stats = await recomputeCampaignStats(campaign.id);
    setCampaign((prev) => (prev ? { ...prev, stats } : prev));
  };

  const handleUpdateRecipient = async (id: string, patch: Partial<Recipient>) => {
    await db.recipients.update(id, patch);
    setRecipients((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const handleDeleteRecipient = async (id: string) => {
    if (!campaign) return;
    await db.recipients.delete(id);
    setRecipients((prev) => prev.filter((r) => r.id !== id));
    const stats = await recomputeCampaignStats(campaign.id);
    setCampaign((prev) => (prev ? { ...prev, stats } : prev));
  };

  const handleClearAllRecipients = async () => {
    if (!campaign) return;
    await db.recipients.where('campaignId').equals(campaign.id).delete();
    setRecipients([]);
    const stats = await recomputeCampaignStats(campaign.id);
    setCampaign((prev) => (prev ? { ...prev, stats } : prev));
  };

  const handleGenerateOne = async (recipientId: string) => {
    if (!campaign) return;
    setGeneratingId(recipientId);
    setErrorMsg(null);
    await persistCampaign(campaign, true);
    try {
      const res = await bgApi.tailorOne(campaign.id, recipientId);
      if (!res.ok) {
        setErrorMsg(res.error || 'Tailoring failed.');
      }
      const freshList = await db.recipients
        .where('[campaignId+orderIndex]')
        .between([campaign.id, Dexie.minKey], [campaign.id, Dexie.maxKey])
        .toArray();
      setRecipients(freshList);
    } finally {
      setGeneratingId(null);
    }
  };

  const handleGenerateAll = async (onlyMissing: boolean) => {
    if (!campaign) return;
    setGeneratingAll(true);
    setErrorMsg(null);
    await persistCampaign(campaign, true);
    try {
      const res = await bgApi.tailorAll(campaign.id, onlyMissing);
      if (!res.ok && res.error) {
        setErrorMsg(res.error);
      }
      const freshList = await db.recipients
        .where('[campaignId+orderIndex]')
        .between([campaign.id, Dexie.minKey], [campaign.id, Dexie.maxKey])
        .toArray();
      setRecipients(freshList);
    } finally {
      setGeneratingAll(false);
    }
  };

  const handleSaveTailorPrompt = async (name: string, prompt: string) => {
    if (!settings) return;
    const nextList = [
      ...(settings.savedTailorPrompts ?? []),
      { id: createId('prm'), name, prompt },
    ];
    const nextSettings: AppSettings = { ...settings, savedTailorPrompts: nextList };
    setSettings(nextSettings);
    await saveSettings(nextSettings);
  };

  const handleDeleteTailorPrompt = async (id: string) => {
    if (!settings) return;
    const nextList = (settings.savedTailorPrompts ?? []).filter((p) => p.id !== id);
    const nextSettings: AppSettings = { ...settings, savedTailorPrompts: nextList };
    setSettings(nextSettings);
    await saveSettings(nextSettings);
  };

  const getSelectedAccountKeys = (c: Campaign): string[] => {
    if (Array.isArray(c.accountKeys) && c.accountKeys.length > 0) {
      return c.accountKeys;
    }
    return c.accountKey ? [c.accountKey] : [];
  };

  const toggleCampaignAccount = (accountKey: string) => {
    if (!campaign) return;
    const current = getSelectedAccountKeys(campaign);
    let next: string[];
    if (current.includes(accountKey)) {
      next = current.filter((k) => k !== accountKey);
    } else {
      next = [...current, accountKey];
    }
    void persistCampaign({
      ...campaign,
      accountKey: next[0] ?? '',
      accountKeys: next,
    });
  };

  const handleSaveAndExit = async () => {
    if (!campaign) return;
    setSaving(true);
    await persistCampaign(campaign, true);
    await recomputeCampaignStats(campaign.id);
    setSaving(false);
    onBack();
  };

  const handleLaunchCampaign = async () => {
    if (!campaign) return;
    setErrorMsg(null);
    if (!campaign.accountKey && campaign.scheduleConfig.dryRunMode !== 'simulate') {
      setErrorMsg('Please select an Outlook account in Step 1 first.');
      return;
    }
    if (recipients.length === 0) {
      setErrorMsg('Please add at least one recipient in Step 2.');
      return;
    }
    if (
      campaign.composeMode === 'normal' &&
      (!campaign.normalTemplate.subject.trim() || !campaign.normalTemplate.body.trim())
    ) {
      setErrorMsg('Please enter both Subject and Email Body in Step 3.');
      return;
    }
    if (
      campaign.composeMode === 'tailor' &&
      (!campaign.tailorConfig.masterSubject.trim() || !campaign.tailorConfig.masterBody.trim())
    ) {
      setErrorMsg('Please enter Master Subject and Master Body in Step 3.');
      return;
    }

    setLaunching(true);
    try {
      await persistCampaign(campaign, true);
      await recomputeCampaignStats(campaign.id);
      const res = await bgApi.startCampaign(campaign.id);
      if (!res.ok) {
        setErrorMsg(res.error || 'Could not start campaign.');
        return;
      }
      onLaunched(campaign.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  };

  if (!campaign || !settings) {
    return <div className="p-8 text-sm text-slate-500">Loading campaign...</div>;
  }

  const boundAccount = accounts.find((a) => a.accountKey === campaign.accountKey);

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleSaveAndExit()}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="w-4 h-4" />
            Campaigns
          </button>
          <span className="text-slate-300">/</span>
          <h1 className="text-lg font-bold text-slate-900">{campaign.name}</h1>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveAndExit()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
        >
          <Save className="w-3.5 h-3.5" />
          Save Draft & Exit
        </button>
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {STEPS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setStep(s.id)}
            className={`px-3 py-2 rounded-lg text-xs font-semibold text-left border transition ${
              step === s.id
                ? 'bg-brand-600 text-white border-brand-600 shadow-sm'
                : step > s.id
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {s.title}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Step 0: Account, Campaign Name, Mode */}
      {step === 0 && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Campaign Name *
            </label>
            <input
              type="text"
              value={campaign.name}
              onChange={(e) => void persistCampaign({ ...campaign, name: e.target.value })}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 outline-none"
            />
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-brand-600" />
                Select {getSupportedProvidersLabel()} Account(s) — Single or Multi-Account Pool *
              </label>
              {accounts.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const onlineKeys = accounts
                      .filter((a) => a.status === 'online')
                      .map((a) => a.accountKey);
                    const keys = onlineKeys.length > 0 ? onlineKeys : accounts.map((a) => a.accountKey);
                    void persistCampaign({
                      ...campaign,
                      accountKey: keys[0] ?? '',
                      accountKeys: keys,
                    });
                  }}
                  className="text-[11px] font-medium text-brand-600 hover:underline"
                >
                  Select All Online ({accounts.filter((a) => a.status === 'online').length})
                </button>
              )}
            </div>
            {getSelectedAccountKeys(campaign).length > 1 && (
              <div className="mb-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
                <strong>
                  Multi-Account Pool ({getSelectedAccountKeys(campaign).length} accounts):
                </strong>{' '}
                Recipients will be distributed round-robin concurrently across all selected Outlook
                accounts, using each account&apos;s own sender profile and daily limit.
              </div>
            )}
            {accounts.length === 0 ? (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                No open {getSupportedProvidersLabel()} tabs detected yet. Open your mail tab(s) and
                click <strong>Scan Tabs</strong> in the top bar.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {accounts.map((acc) => {
                  const selectedKeys = getSelectedAccountKeys(campaign);
                  const selected = selectedKeys.includes(acc.accountKey);
                  return (
                    <button
                      key={acc.accountKey}
                      type="button"
                      onClick={() => toggleCampaignAccount(acc.accountKey)}
                      className={`text-left p-3 rounded-xl border transition ${
                        selected
                          ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-300'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            readOnly
                            checked={selected}
                            className="rounded text-brand-600 pointer-events-none"
                          />
                          <span className="text-xs font-bold text-slate-900 truncate">
                            {acc.email}
                          </span>
                        </div>
                        <span
                          className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 ${
                            acc.status === 'online'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {acc.status === 'online' ? 'Online' : acc.status}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 pl-5">
                        Container: <strong>{acc.containerName}</strong> • {acc.origin}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Composition Mode
            </label>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => void persistCampaign({ ...campaign, composeMode: 'normal' })}
                className={`text-left p-4 rounded-xl border transition ${
                  campaign.composeMode === 'normal'
                    ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-300'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                  <FileText className="w-4 h-4 text-brand-600" />
                  Normal Mode (Template + Merge Fields)
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Write your Subject & Body with placeholders like {'{{name}}'}, {'{{my_phone}}'},
                  and {'{{my_email}}'}. Supports both Individual and Bulk Mail.
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  void persistCampaign({
                    ...campaign,
                    composeMode: 'tailor',
                    deliveryMode: 'individual',
                  })
                }
                className={`text-left p-4 rounded-xl border transition ${
                  campaign.composeMode === 'tailor'
                    ? 'border-brand-500 bg-brand-50/50 ring-1 ring-brand-300'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                  <Sparkles className="w-4 h-4 text-brand-600" />
                  Tailor Mode (AI Personalized via XPIKI)
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Provide one Master Email and let XPIKI AI tailor a unique message for each person
                  based on their bio or resume.
                </p>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 1: Recipients, Bios & GitHub URLs */}
      {step === 1 && (
        <div className="space-y-4">
          <RecipientImporter onImportContacts={(c) => void handleImportContacts(c)} />
          <RecipientTable
            recipients={recipients}
            composeMode={campaign.composeMode}
            onUpdate={(id, patch) => void handleUpdateRecipient(id, patch)}
            onDelete={(id) => void handleDeleteRecipient(id)}
            onClearAll={() => void handleClearAllRecipients()}
          />
        </div>
      )}

      {/* Step 2: Compose */}
      {step === 2 &&
        (campaign.composeMode === 'normal' ? (
          <NormalComposer
            template={campaign.normalTemplate}
            deliveryMode={campaign.deliveryMode}
            recipients={recipients}
            senderProfile={boundAccount?.senderProfile}
            onChange={(next) => void persistCampaign({ ...campaign, normalTemplate: next })}
          />
        ) : (
          <TailorComposer
            tailorConfig={campaign.tailorConfig}
            defaultModel={settings.ai.defaultModel}
            apiKeyConfigured={Boolean(settings.ai.apiKey.trim())}
            recipients={recipients}
            senderProfile={boundAccount?.senderProfile}
            savedPrompts={settings.savedTailorPrompts ?? []}
            onChange={(next) => void persistCampaign({ ...campaign, tailorConfig: next })}
            onSavePrompt={handleSaveTailorPrompt}
            onDeletePrompt={handleDeleteTailorPrompt}
            onGenerateAll={handleGenerateAll}
            onGenerateOne={handleGenerateOne}
            onEditTailored={(id, subject, body) =>
              void handleUpdateRecipient(id, {
                tailoredSubject: subject,
                tailoredBody: body,
                tailorStatus: 'ready',
              })
            }
            onUpdateRecipientPrompt={(id, customPrompt) =>
              void handleUpdateRecipient(id, { customPrompt })
            }
            generatingAll={generatingAll}
            generatingId={generatingId}
          />
        ))}

      {/* Step 3: Interval & Bulk */}
      {step === 3 && (
        <ScheduleConfigurator
          deliveryMode={campaign.deliveryMode}
          bulkConfig={campaign.bulkConfig}
          composeMode={campaign.composeMode}
          scheduleConfig={campaign.scheduleConfig}
          recipientCount={recipients.length}
          onChangeDelivery={(mode, bulkConfig) =>
            void persistCampaign({ ...campaign, deliveryMode: mode, bulkConfig })
          }
          onChangeSchedule={(scheduleConfig) =>
            void persistCampaign({ ...campaign, scheduleConfig })
          }
        />
      )}

      {/* Step 4: Review & Start */}
      {step === 4 && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            Ready to Launch Campaign
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="bg-slate-50 rounded-lg p-3 space-y-1 border border-slate-200">
              <div className="text-slate-500">Outlook Account(s)</div>
              <div className="font-semibold text-slate-900">
                {getSelectedAccountKeys(campaign).length > 1
                  ? `Multi-Account Pool (${getSelectedAccountKeys(campaign).length} accounts concurrently)`
                  : boundAccount
                  ? `[${boundAccount.containerName}] ${boundAccount.email}`
                  : 'Not selected'}
              </div>
            </div>
            <div className="bg-slate-50 rounded-lg p-3 space-y-1 border border-slate-200">
              <div className="text-slate-500">Recipients</div>
              <div className="font-semibold text-slate-900">
                {recipients.length} total ({recipients.filter((r) => r.sendStatus === 'pending').length}{' '}
                pending)
              </div>
            </div>
            <div className="bg-slate-50 rounded-lg p-3 space-y-1 border border-slate-200">
              <div className="text-slate-500">Mode</div>
              <div className="font-semibold text-slate-900">
                {campaign.composeMode === 'tailor' ? 'AI Tailor Mode (XPIKI)' : 'Normal Template Mode'} •{' '}
                {campaign.deliveryMode === 'bulk'
                  ? `Bulk (${campaign.bulkConfig.field.toUpperCase()}, batch ${campaign.bulkConfig.batchSize})`
                  : 'Individual 1-to-1'}
              </div>
            </div>
            <div className="bg-slate-50 rounded-lg p-3 space-y-1 border border-slate-200">
              <div className="text-slate-500">Interval & Execution</div>
              <div className="font-semibold text-slate-900">
                {campaign.scheduleConfig.mainIntervalSec}s{' '}
                {campaign.scheduleConfig.randomEnabled
                  ? `(Random ±${campaign.scheduleConfig.jitterPercent}%)`
                  : '(Fixed)'}{' '}
                •{' '}
                {campaign.scheduleConfig.dryRunMode === 'off'
                  ? 'Live Send'
                  : campaign.scheduleConfig.dryRunMode === 'save_draft'
                  ? 'Save to Drafts'
                  : 'Simulate Only'}
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={launching}
              onClick={() => void handleLaunchCampaign()}
              className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm disabled:opacity-50"
            >
              <Play className="w-4 h-4" />
              {launching ? 'Starting...' : 'Start Background Sending'}
            </button>
          </div>
        </div>
      )}

      {/* Footer Nav */}
      <div className="flex items-center justify-between pt-2">
        <button
          type="button"
          disabled={step === 0}
          onClick={() => setStep((s) => Math.max(0, s - 1))}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Previous
        </button>

        {step < STEPS.length - 1 && (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
          >
            Next Step
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
