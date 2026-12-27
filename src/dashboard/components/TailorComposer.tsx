import React, { useMemo, useState } from 'react';
import {
  Sparkles,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Edit3,
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  Bookmark,
  Trash2,
  Eye,
  EyeOff,
  GitBranch,
} from 'lucide-react';
import type {
  Recipient,
  SavedTailorPrompt,
  SenderProfile,
  TailorConfig,
} from '../../shared/types';
import { DEFAULT_GITHUB_OPTIONS } from '../../background/githubClient';
import { buildTailorPrompts, promptRequestsGitHubScan } from '../../background/xpikiClient';

const PAGE_SIZE = 30;

const QUICK_PROMPT_CHIPS = [
  {
    label: 'Scan GitHub Repos',
    text: 'Inspect their GitHub repositories (from their GitHub URL) and naturally reference specific projects, languages, or README details that connect to my message.',
  },
  {
    label: 'Concise (<120 words)',
    text: 'Keep the entire email concise (under 120 words) with short, punchy paragraphs.',
  },
  {
    label: 'Technical Match',
    text: 'Highlight specific technical skills, tools, or projects from their bio/resume that align with my message.',
  },
  {
    label: 'Warm & Casual',
    text: 'Use a warm, conversational, human tone — avoid stiff corporate language.',
  },
  {
    label: 'Keep Subject Unchanged',
    text: 'Keep the Master Subject exactly as written without changing it.',
  },
  {
    label: 'Clear 15-min CTA',
    text: 'End with a low-friction call-to-action asking for a quick 15-minute chat next week.',
  },
  {
    label: 'No Buzzwords',
    text: 'Avoid generic AI clichés like "I hope this email finds you well", "delve", or "synergy".',
  },
];

interface TailorComposerProps {
  tailorConfig: TailorConfig;
  defaultModel: string;
  apiKeyConfigured: boolean;
  recipients: Recipient[];
  senderProfile?: SenderProfile;
  savedPrompts: SavedTailorPrompt[];
  onChange: (next: TailorConfig) => void;
  onSavePrompt: (name: string, prompt: string) => Promise<void>;
  onDeletePrompt: (id: string) => Promise<void>;
  onGenerateAll: (onlyMissing: boolean) => Promise<void>;
  onGenerateOne: (recipientId: string) => Promise<void>;
  onEditTailored: (recipientId: string, subject: string, body: string) => void;
  onUpdateRecipientPrompt: (recipientId: string, customPrompt: string) => void;
  generatingAll: boolean;
  generatingId: string | null;
}

export const TailorComposer: React.FC<TailorComposerProps> = ({
  tailorConfig,
  defaultModel,
  apiKeyConfigured,
  recipients,
  senderProfile,
  savedPrompts,
  onChange,
  onSavePrompt,
  onDeletePrompt,
  onGenerateAll,
  onGenerateOne,
  onEditTailored,
  onUpdateRecipientPrompt,
  generatingAll,
  generatingId,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptName, setPromptName] = useState('');
  const [showSaveBox, setShowSaveBox] = useState(false);

  const additionalPrompt = tailorConfig.additionalPrompt ?? '';
  const ghOpts = { ...DEFAULT_GITHUB_OPTIONS, ...(tailorConfig.githubOptions ?? {}) };
  const recipientsWithGithub = recipients.filter((r) => Boolean(r.githubUrl?.trim())).length;
  const promptWantsGithub = promptRequestsGitHubScan(additionalPrompt);
  const readyCount = recipients.filter((r) => r.tailorStatus === 'ready').length;
  const missingBioCount = recipients.filter((r) => !r.bioText.trim()).length;
  const totalPages = Math.max(1, Math.ceil(recipients.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRecipients = recipients.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const sampleRecipient: Partial<Recipient> = recipients[0] ?? {
    name: 'Alex Morgan',
    email: 'alex.morgan@example.com',
    bioText: 'Electrical & Software Engineer focused on embedded firmware and Python.',
    customFields: { location: 'Seattle, WA' },
  };

  const previewPrompts = useMemo(() => {
    if (!showPromptPreview) return null;
    return buildTailorPrompts({
      masterSubject: tailorConfig.masterSubject,
      masterBody: tailorConfig.masterBody,
      instructions: tailorConfig.instructions,
      additionalPrompt,
      recipientPrompt: sampleRecipient.customPrompt,
      recipient: sampleRecipient,
      sender: senderProfile,
    });
  }, [
    showPromptPreview,
    tailorConfig.masterSubject,
    tailorConfig.masterBody,
    tailorConfig.instructions,
    additionalPrompt,
    sampleRecipient,
    senderProfile,
  ]);

  const appendChip = (text: string) => {
    const current = additionalPrompt.trim();
    const next = current ? `${current}\n- ${text}` : `- ${text}`;
    onChange({ ...tailorConfig, additionalPrompt: next });
  };

  const handleConfirmSavePrompt = async () => {
    if (!promptName.trim() || !additionalPrompt.trim()) return;
    setSavingPrompt(true);
    try {
      await onSavePrompt(promptName.trim(), additionalPrompt.trim());
      setPromptName('');
      setShowSaveBox(false);
    } finally {
      setSavingPrompt(false);
    }
  };

  return (
    <div className="space-y-4">
      {!apiKeyConfigured && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>XPIKI API key not set yet.</strong> Open the <strong>Settings</strong> tab to
            paste your API key for <code>https://api.xpiki.com/v1</code> and pick your preferred AI
            model.
          </div>
        </div>
      )}

      {/* Master Email Card */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-brand-600" />
              Master Email (Base Pitch for AI Tailoring)
            </h3>
            <p className="text-xs text-slate-500">
              XPIKI AI will personalize this email for every recipient based on their bio or resume.
            </p>
          </div>
          <div className="text-xs text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full">
            Model:{' '}
            <strong className="text-slate-800">{tailorConfig.modelOverride || defaultModel}</strong>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Master Subject *
          </label>
          <input
            type="text"
            value={tailorConfig.masterSubject}
            onChange={(e) => onChange({ ...tailorConfig, masterSubject: e.target.value })}
            placeholder="Exploring a collaboration with you, {{first_name}}"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Master Email Body *
          </label>
          <textarea
            rows={7}
            value={tailorConfig.masterBody}
            onChange={(e) => onChange({ ...tailorConfig, masterBody: e.target.value })}
            placeholder={`Hi {{name}},\n\nWrite your core message, value proposition, and call-to-action here. The AI will keep your main point while tailoring the opening and details to each person's bio or resume.\n\nBest,\n{{my_name}}\n{{my_phone}}`}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 outline-none leading-relaxed"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Model Override (optional — leave blank for Settings default)
            </label>
            <input
              type="text"
              value={tailorConfig.modelOverride ?? ''}
              onChange={(e) => onChange({ ...tailorConfig, modelOverride: e.target.value })}
              placeholder={defaultModel}
              className="w-full border border-slate-300 rounded-lg px-3 py-1.5 text-xs focus:ring-2 focus:ring-brand-500 outline-none font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Generation Timing
            </label>
            <div className="flex gap-2 text-xs">
              <label className="flex-1 flex items-center gap-1.5 border rounded-lg px-2.5 py-1.5 cursor-pointer bg-slate-50">
                <input
                  type="radio"
                  checked={tailorConfig.executionMode === 'review_first'}
                  onChange={() => onChange({ ...tailorConfig, executionMode: 'review_first' })}
                />
                <span>Review First</span>
              </label>
              <label className="flex-1 flex items-center gap-1.5 border rounded-lg px-2.5 py-1.5 cursor-pointer bg-slate-50">
                <input
                  type="radio"
                  checked={tailorConfig.executionMode === 'on_the_fly'}
                  onChange={() => onChange({ ...tailorConfig, executionMode: 'on_the_fly' })}
                />
                <span>Auto On-the-Fly</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      {/* Dedicated Additional Prompt to AI Card (Before Tailoring) */}
      <div className="bg-white rounded-xl border-2 border-brand-200 shadow-sm p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <MessageSquarePlus className="w-4 h-4 text-brand-600" />
              Additional Prompt to AI Model (Before Tailoring)
            </h3>
            <p className="text-xs text-slate-500">
              Tell the AI exactly how you want messages tailored — tone, length, angle, rules,
              language, or what to emphasize/avoid. Strictly prioritized over default behavior.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {savedPrompts.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const found = savedPrompts.find((p) => p.id === e.target.value);
                  if (found) {
                    onChange({ ...tailorConfig, additionalPrompt: found.prompt });
                  }
                }}
                className="text-xs border border-slate-300 rounded-lg px-2 py-1 bg-white text-slate-700"
              >
                <option value="">Load saved prompt...</option>
                {savedPrompts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={!additionalPrompt.trim()}
              onClick={() => setShowSaveBox((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <Bookmark className="w-3.5 h-3.5 text-brand-600" />
              Save Prompt
            </button>

            <button
              type="button"
              onClick={() => setShowPromptPreview((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            >
              {showPromptPreview ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5 text-brand-600" />
              )}
              {showPromptPreview ? 'Hide Preview' : 'Preview Prompt'}
            </button>
          </div>
        </div>

        {/* Save Prompt Inline Box */}
        {showSaveBox && (
          <div className="flex flex-wrap items-center gap-2 bg-brand-50 border border-brand-200 rounded-lg p-2.5">
            <input
              type="text"
              value={promptName}
              onChange={(e) => setPromptName(e.target.value)}
              placeholder="Prompt preset name (e.g., Recruiting — Short & Technical)"
              className="flex-1 min-w-[220px] border border-slate-300 rounded-md px-2.5 py-1 text-xs bg-white outline-none focus:ring-1 focus:ring-brand-500"
            />
            <button
              type="button"
              disabled={savingPrompt || !promptName.trim()}
              onClick={() => void handleConfirmSavePrompt()}
              className="px-3 py-1 text-xs font-semibold rounded-md bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {savingPrompt ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => setShowSaveBox(false)}
              className="text-xs text-slate-600 hover:text-slate-900 px-1"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Quick Style Chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500 mr-1">Quick add:</span>
          {QUICK_PROMPT_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              onClick={() => appendChip(chip.text)}
              className="px-2 py-0.5 text-[11px] font-medium rounded-full bg-brand-50 text-brand-700 border border-brand-200 hover:bg-brand-100 transition"
            >
              + {chip.label}
            </button>
          ))}
        </div>

        <textarea
          rows={4}
          value={additionalPrompt}
          onChange={(e) => onChange({ ...tailorConfig, additionalPrompt: e.target.value })}
          placeholder={`Write any custom instructions for the AI model before tailoring, e.g.:\n- Focus on their DevOps or Electrical Engineering background and connect it to our open role.\n- Keep it under 130 words, friendly and direct.\n- Do not change the subject line.\n- Sign off with my phone number.`}
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-brand-500 outline-none leading-relaxed"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(tailorConfig.tailorWithoutBio)}
                onChange={(e) => onChange({ ...tailorConfig, tailorWithoutBio: e.target.checked })}
              />
              <span>Also run AI tailoring on recipients who have no bio/resume</span>
            </label>

            {recipientsWithGithub > 0 && (
              <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ghOpts.enabled}
                  onChange={(e) =>
                    onChange({
                      ...tailorConfig,
                      githubOptions: { ...ghOpts, enabled: e.target.checked },
                    })
                  }
                />
                <span>Fetch repo data via GitHub API when prompt mentions GitHub/repos</span>
              </label>
            )}
          </div>

          {additionalPrompt.trim() && (
            <button
              type="button"
              onClick={() => onChange({ ...tailorConfig, additionalPrompt: '' })}
              className="text-[11px] text-slate-500 hover:text-rose-600"
            >
              Clear prompt
            </button>
          )}
        </div>

        {recipientsWithGithub > 0 && promptWantsGithub && (
          <div className="flex items-center gap-2 text-xs bg-purple-50 border border-purple-200 text-purple-900 rounded-lg px-3 py-2">
            <GitBranch className="w-3.5 h-3.5 text-purple-600 shrink-0" />
            <span>
              <strong>Prompt-driven GitHub scan active:</strong>{' '}
              {ghOpts.enabled
                ? `Will inspect repositories for ${recipientsWithGithub} recipient(s) with GitHub URLs during tailoring.`
                : `Passing raw GitHub URLs directly to the AI model for ${recipientsWithGithub} recipient(s) (local GitHub API fetch disabled).`}
            </span>
          </div>
        )}

        {/* Saved Prompts Manage Chips */}
        {savedPrompts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">Saved:</span>
            {savedPrompts.map((p) => (
              <span
                key={p.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] border border-slate-200"
              >
                <button
                  type="button"
                  onClick={() => onChange({ ...tailorConfig, additionalPrompt: p.prompt })}
                  className="hover:text-brand-700 font-medium"
                  title={p.prompt}
                >
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={() => void onDeletePrompt(p.id)}
                  className="text-slate-400 hover:text-rose-600"
                  title="Delete saved prompt"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Exact Prompt Preview Drawer */}
        {showPromptPreview && previewPrompts && (
          <div className="bg-slate-900 text-slate-100 rounded-lg p-3 space-y-2 text-[11px] font-mono max-h-64 overflow-y-auto">
            <div className="text-brand-300 font-semibold">
              Preview for {sampleRecipient.name || sampleRecipient.email}:
            </div>
            <div>
              <div className="text-slate-400 uppercase text-[10px]">System Message</div>
              <div className="whitespace-pre-wrap text-slate-200 mt-0.5">
                {previewPrompts.systemPrompt}
              </div>
            </div>
            <div className="pt-2 border-t border-slate-700">
              <div className="text-slate-400 uppercase text-[10px]">User Message</div>
              <div className="whitespace-pre-wrap text-slate-200 mt-0.5">
                {previewPrompts.userPrompt}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Batch Generation & Review Panel */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-slate-800">
              Tailored Drafts ({readyCount} / {recipients.length} ready)
            </h4>
            {missingBioCount > 0 && !additionalPrompt.trim() && !tailorConfig.tailorWithoutBio && (
              <p className="text-[11px] text-amber-700">
                {missingBioCount} recipient(s) have no bio/resume — they will use the Master Email
                template unless you enter an Additional Prompt or enable tailoring without bio.
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={generatingAll || recipients.length === 0 || !tailorConfig.masterBody.trim()}
              onClick={() => void onGenerateAll(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {generatingAll ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              Generate Missing
            </button>
            <button
              type="button"
              disabled={generatingAll || recipients.length === 0 || !tailorConfig.masterBody.trim()}
              onClick={() => void onGenerateAll(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Regenerate All
            </button>
          </div>
        </div>

        {recipients.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            Add recipients with bios/resumes in Step 2 to generate tailored emails.
          </div>
        ) : (
          <>
            <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
              {pageRecipients.map((r) => {
                const isExpanded = expandedId === r.id;
                const isBusy = generatingId === r.id || r.tailorStatus === 'generating';
                return (
                  <div key={r.id} className="p-3 hover:bg-slate-50/70">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-slate-800 truncate">
                            {r.name || r.email}
                          </span>
                          <span className="text-[11px] text-slate-500 truncate">{r.email}</span>
                          {r.tailorStatus === 'ready' && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full">
                              <CheckCircle2 className="w-3 h-3" /> Ready
                            </span>
                          )}
                          {r.tailorStatus === 'error' && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold bg-rose-100 text-rose-700 px-1.5 py-0.5 rounded-full">
                              <AlertCircle className="w-3 h-3" /> Error
                            </span>
                          )}
                          {r.customPrompt?.trim() && (
                            <span className="text-[10px] font-medium bg-brand-50 text-brand-700 border border-brand-200 px-1.5 py-0.5 rounded-full">
                              Custom note
                            </span>
                          )}
                        </div>
                        {r.tailoredSubject && (
                          <div className="text-xs text-slate-600 truncate mt-0.5">
                            Subject: {r.tailoredSubject}
                          </div>
                        )}
                        {r.tailorError && (
                          <div className="text-[11px] text-rose-600 mt-0.5">{r.tailorError}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy || !tailorConfig.masterBody.trim()}
                          onClick={() => void onGenerateOne(r.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3 text-brand-600" />
                          )}
                          {r.tailorStatus === 'ready' ? 'Regenerate' : 'Tailor'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : r.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                        >
                          <Edit3 className="w-3 h-3" />
                          {isExpanded ? 'Hide' : 'Review / Edit'}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 pt-3 border-t border-slate-200 space-y-2.5">
                        {/* Per-recipient extra prompt */}
                        <div className="bg-brand-50/50 border border-brand-200 rounded-lg p-2.5 space-y-1.5">
                          <label className="block text-[11px] font-semibold text-brand-900">
                            Extra Prompt for {r.name || r.email} (optional)
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={r.customPrompt ?? ''}
                              onChange={(e) => onUpdateRecipientPrompt(r.id, e.target.value)}
                              placeholder="e.g., Mention we both went to NYU, keep under 100 words..."
                              className="flex-1 border border-slate-300 rounded-md px-2.5 py-1.5 text-xs bg-white outline-none focus:ring-1 focus:ring-brand-500"
                            />
                            <button
                              type="button"
                              disabled={isBusy || !tailorConfig.masterBody.trim()}
                              onClick={() => void onGenerateOne(r.id)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50 shrink-0"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )}
                              Tailor with Note
                            </button>
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Tailored Subject
                          </label>
                          <input
                            type="text"
                            value={r.tailoredSubject ?? ''}
                            onChange={(e) =>
                              onEditTailored(r.id, e.target.value, r.tailoredBody ?? '')
                            }
                            className="w-full border border-slate-300 rounded-md px-2.5 py-1.5 text-xs bg-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            Tailored Body
                          </label>
                          <textarea
                            rows={6}
                            value={r.tailoredBody ?? ''}
                            onChange={(e) =>
                              onEditTailored(r.id, r.tailoredSubject ?? '', e.target.value)
                            }
                            className="w-full border border-slate-300 rounded-md px-2.5 py-1.5 text-xs bg-white leading-relaxed"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {totalPages > 1 && (
              <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Showing {safePage * PAGE_SIZE + 1}–
                  {Math.min((safePage + 1) * PAGE_SIZE, recipients.length)} of {recipients.length}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage === 0}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    className="p-1 rounded border border-slate-200 bg-white disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span>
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
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
