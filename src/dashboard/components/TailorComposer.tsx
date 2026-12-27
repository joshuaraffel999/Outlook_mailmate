import React, { useState } from 'react';
import {
  Sparkles,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Edit3,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { Recipient, TailorConfig } from '../../shared/types';

const PAGE_SIZE = 30;

interface TailorComposerProps {
  tailorConfig: TailorConfig;
  defaultModel: string;
  apiKeyConfigured: boolean;
  recipients: Recipient[];
  onChange: (next: TailorConfig) => void;
  onGenerateAll: (onlyMissing: boolean) => Promise<void>;
  onGenerateOne: (recipientId: string) => Promise<void>;
  onEditTailored: (recipientId: string, subject: string, body: string) => void;
  generatingAll: boolean;
  generatingId: string | null;
}

export const TailorComposer: React.FC<TailorComposerProps> = ({
  tailorConfig,
  defaultModel,
  apiKeyConfigured,
  recipients,
  onChange,
  onGenerateAll,
  onGenerateOne,
  onEditTailored,
  generatingAll,
  generatingId,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const readyCount = recipients.filter((r) => r.tailorStatus === 'ready').length;
  const missingBioCount = recipients.filter((r) => !r.bioText.trim()).length;
  const totalPages = Math.max(1, Math.ceil(recipients.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRecipients = recipients.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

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
            Model: <strong className="text-slate-800">{tailorConfig.modelOverride || defaultModel}</strong>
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

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Tailoring Instructions (optional)
            </label>
            <textarea
              rows={3}
              value={tailorConfig.instructions}
              onChange={(e) => onChange({ ...tailorConfig, instructions: e.target.value })}
              placeholder="e.g., Warm and concise (<160 words). Mention 1-2 specific highlights from their resume or bio naturally."
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs focus:ring-2 focus:ring-brand-500 outline-none"
            />
          </div>

          <div className="space-y-3">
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
      </div>

      {/* Batch Generation & Review Panel */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-slate-800">
              Tailored Drafts ({readyCount} / {recipients.length} ready)
            </h4>
            {missingBioCount > 0 && (
              <p className="text-[11px] text-amber-700">
                {missingBioCount} recipient(s) have no bio/resume — they will gracefully use the
                Master Email template.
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
          <div className="divide-y divide-slate-100 max-h-[360px] overflow-y-auto">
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
                    <div className="mt-3 pt-3 border-t border-slate-200 space-y-2">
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
