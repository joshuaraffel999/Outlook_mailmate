import React, { useMemo, useState } from 'react';
import {
  Trash2,
  FileText,
  Paperclip,
  Search,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
} from 'lucide-react';
import type { ComposeMode, Recipient } from '../../shared/types';
import { extractDocumentText, isValidEmail } from '../../shared/parsers';

const PAGE_SIZE = 50;

type RecipientFilter = 'all' | 'has_github' | 'missing_bio';

interface RecipientTableProps {
  recipients: Recipient[];
  composeMode: ComposeMode;
  onUpdate: (id: string, patch: Partial<Recipient>) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export const RecipientTable: React.FC<RecipientTableProps> = ({
  recipients,
  composeMode,
  onUpdate,
  onDelete,
  onClearAll,
}) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<RecipientFilter>('all');
  const [page, setPage] = useState(0);
  const [editingBioId, setEditingBioId] = useState<string | null>(null);

  const isTailor = composeMode === 'tailor';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return recipients.filter((r) => {
      if (isTailor && filter === 'has_github' && !r.githubUrl?.trim()) return false;
      if (isTailor && filter === 'missing_bio' && r.bioText.trim()) return false;
      if (!q) return true;
      return (
        r.email.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q) ||
        r.bioText.toLowerCase().includes(q) ||
        (r.githubUrl ?? '').toLowerCase().includes(q)
      );
    });
  }, [recipients, search, filter, isTailor]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const handleAttachBioFile = async (recipientId: string, file?: File) => {
    if (!file) return;
    const doc = await extractDocumentText(file);
    onUpdate(recipientId, {
      bioText: doc.text,
      sourceFileName: file.name,
    });
  };

  const colSpan = isTailor ? 7 : 6;

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">
            Recipients ({filtered.length}
            {filtered.length !== recipients.length ? ` / ${recipients.length}` : ''})
          </h3>

          {isTailor && recipients.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'has_github', label: 'Has GitHub' },
                  { id: 'missing_bio', label: 'Missing Bio' },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    setFilter(pill.id);
                    setPage(0);
                  }}
                  className={`px-2 py-0.5 rounded-full text-[11px] font-medium border transition ${
                    filter === pill.id
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
              placeholder="Search recipients..."
              className="pl-8 pr-3 py-1 text-xs border border-slate-300 rounded-lg bg-white outline-none focus:ring-1 focus:ring-brand-500"
            />
          </div>
          {totalPages > 1 && (
            <div className="flex items-center gap-1 text-[11px] text-slate-600">
              <button
                type="button"
                disabled={safePage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="p-1 rounded border border-slate-200 bg-white disabled:opacity-40"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span>
                {safePage + 1}/{totalPages}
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
          {recipients.length > 0 && (
            <button
              type="button"
              onClick={onClearAll}
              className="text-xs text-rose-600 hover:text-rose-800 px-2 py-1 font-medium"
            >
              Clear All
            </button>
          )}
        </div>
      </div>

      {recipients.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-500">
          No recipients yet. Import an Excel/CSV file, drop resumes, or quick-paste contacts above.
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[420px]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-50 sticky top-0 z-10 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-3 w-10">#</th>
                <th className="py-2 px-3">Email</th>
                <th className="py-2 px-3">Name</th>
                {isTailor && <th className="py-2 px-3 min-w-[190px]">GitHub URL</th>}
                <th className="py-2 px-3">Bio / Resume</th>
                <th className="py-2 px-3 w-24">Status</th>
                <th className="py-2 px-3 w-12"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageRows.map((r, i) => {
                const rowNumber = safePage * PAGE_SIZE + i + 1;
                const emailOk = isValidEmail(r.email);
                const isEditingBio = editingBioId === r.id;
                const normalizedLink = r.githubUrl?.trim()
                  ? /^https?:\/\//i.test(r.githubUrl.trim())
                    ? r.githubUrl.trim()
                    : `https://${r.githubUrl.trim()}`
                  : '';

                return (
                  <React.Fragment key={r.id}>
                    <tr className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 text-slate-400">{rowNumber}</td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={r.email}
                          onChange={(e) => onUpdate(r.id, { email: e.target.value })}
                          className={`w-full bg-transparent border rounded px-2 py-1 outline-none focus:bg-white ${
                            emailOk
                              ? 'border-transparent hover:border-slate-200 focus:border-brand-500'
                              : 'border-rose-300 bg-rose-50 text-rose-700'
                          }`}
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={r.name}
                          onChange={(e) => onUpdate(r.id, { name: e.target.value })}
                          placeholder="(No name)"
                          className="w-full bg-transparent border border-transparent hover:border-slate-200 focus:border-brand-500 focus:bg-white rounded px-2 py-1 outline-none"
                        />
                      </td>
                      {isTailor && (
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={r.githubUrl ?? ''}
                              onChange={(e) =>
                                onUpdate(r.id, {
                                  githubUrl: e.target.value,
                                  githubStatus: 'none',
                                  githubData: undefined,
                                  githubError: undefined,
                                })
                              }
                              placeholder="https://github.com/username"
                              className="flex-1 min-w-[140px] bg-transparent border border-transparent hover:border-slate-200 focus:border-brand-500 focus:bg-white rounded px-1.5 py-1 text-[11px] font-mono outline-none"
                            />
                            {normalizedLink && (
                              <a
                                href={normalizedLink}
                                target="_blank"
                                rel="noreferrer"
                                className="text-slate-400 hover:text-brand-600 p-0.5 shrink-0"
                                title="Open GitHub link"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </td>
                      )}
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingBioId(isEditingBio ? null : r.id)}
                            className="inline-flex items-center gap-1 text-left max-w-[240px] truncate text-slate-600 hover:text-brand-700"
                          >
                            <FileText className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                            {r.bioText.trim() ? (
                              <span className="truncate">
                                {r.sourceFileName ? `[${r.sourceFileName}] ` : ''}
                                {r.bioText.slice(0, 65)}
                              </span>
                            ) : (
                              <span className="text-slate-400 italic">Add bio/resume...</span>
                            )}
                          </button>
                          <label
                            className="cursor-pointer text-slate-400 hover:text-brand-600"
                            title="Attach resume file (.pdf, .docx, .doc, .txt, .md)"
                          >
                            <Paperclip className="w-3.5 h-3.5" />
                            <input
                              type="file"
                              accept=".pdf,.docx,.doc,.txt,.md"
                              className="hidden"
                              onChange={(e) => {
                                void handleAttachBioFile(r.id, e.target.files?.[0]);
                                e.target.value = '';
                              }}
                            />
                          </label>
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            r.sendStatus === 'sent'
                              ? 'bg-emerald-100 text-emerald-700'
                              : r.sendStatus === 'failed'
                              ? 'bg-rose-100 text-rose-700'
                              : r.sendStatus === 'sending'
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {r.sendStatus}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => onDelete(r.id)}
                          className="text-slate-400 hover:text-rose-600 p-1"
                          title="Remove recipient"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                    {isEditingBio && (
                      <tr className="bg-slate-50">
                        <td colSpan={colSpan} className="p-3">
                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-medium text-slate-700">
                                Bio / Resume text for {r.name || r.email}
                              </span>
                              <button
                                type="button"
                                onClick={() => setEditingBioId(null)}
                                className="text-xs font-medium text-brand-600 hover:underline"
                              >
                                Done
                              </button>
                            </div>
                            <textarea
                              rows={5}
                              value={r.bioText}
                              onChange={(e) => onUpdate(r.id, { bioText: e.target.value })}
                              className="w-full border border-slate-300 rounded-lg p-2.5 text-xs bg-white outline-none focus:ring-2 focus:ring-brand-500"
                              placeholder="Paste bio, resume, or notes..."
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
