import React, { useMemo, useState } from 'react';
import {
  FileSpreadsheet,
  FileText,
  UserPlus,
  ClipboardPaste,
  Upload,
  AlertTriangle,
  Check,
  Sparkles,
  Loader2,
  Table2,
} from 'lucide-react';
import {
  ALL_ACCEPTED_EXTENSIONS,
  analyzeQuickPaste,
  buildContactsFromTable,
  classifyFile,
  detectTableColumns,
  isValidEmail,
  mapSpreadsheetToContacts,
  normalizeEmail,
  parseDocumentFile,
  parseExcelBuffer,
  parseSpreadsheetFile,
  type ColumnMapping,
  type ExtractedContact,
  type ParsedSpreadsheet,
  type QuickPasteColumnInfo,
  type QuickPasteColumnRole,
} from '../../shared/parsers';
import { bgApi } from '../api';

interface RecipientImporterProps {
  onImportContacts: (contacts: ExtractedContact[]) => void;
}

type ImportTab = 'manual' | 'paste' | 'spreadsheet' | 'documents';

export const RecipientImporter: React.FC<RecipientImporterProps> = ({ onImportContacts }) => {
  const [tab, setTab] = useState<ImportTab>('spreadsheet');
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualGithub, setManualGithub] = useState('');
  const [manualBio, setManualBio] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteHeaderOverride, setPasteHeaderOverride] = useState<boolean | undefined>(undefined);
  const [pasteColOverrides, setPasteColOverrides] = useState<Record<number, QuickPasteColumnRole>>(
    {},
  );
  const [aiParsing, setAiParsing] = useState(false);

  const [docMode, setDocMode] = useState<'auto' | 'single_resume' | 'contact_list'>('auto');
  const [spreadsheet, setSpreadsheet] = useState<ParsedSpreadsheet | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({
    emailColumn: '',
    nameColumn: '',
    bioColumn: '',
    githubColumn: '',
  });
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Instant live analysis of Quick Paste text + user column role overrides
  const pasteAnalysis = useMemo(() => {
    const base = analyzeQuickPaste(pasteText);
    if (!base.isTabular || base.allTableRows.length === 0) {
      return base;
    }

    const detected =
      pasteHeaderOverride !== undefined
        ? detectTableColumns(base.allTableRows, pasteHeaderOverride)
        : {
            hasHeaderRow: base.hasHeaderRow,
            columns: base.columns,
            tableRows: base.tableRows,
          };

    const effectiveCols: QuickPasteColumnInfo[] = detected.columns.map((col) => {
      const override = pasteColOverrides[col.index];
      if (!override) return col;
      return {
        ...col,
        role: override,
        customKey: override === 'location' ? 'location' : col.customKey,
      };
    });

    const { contacts, skippedLines } = buildContactsFromTable(detected.tableRows, effectiveCols);
    return {
      ...base,
      hasHeaderRow: detected.hasHeaderRow,
      columns: effectiveCols,
      tableRows: detected.tableRows,
      contacts,
      skippedLines,
    };
  }, [pasteText, pasteHeaderOverride, pasteColOverrides]);

  const handlePasteTextChange = (val: string) => {
    setPasteText(val);
    setPasteHeaderOverride(undefined);
    setPasteColOverrides({});
    setStatusMsg(null);
  };

  const handleManualAdd = (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    if (!isValidEmail(manualEmail)) {
      setStatusMsg('Please enter a valid email address.');
      return;
    }
    onImportContacts([
      {
        email: normalizeEmail(manualEmail),
        name: manualName.trim(),
        bioText: manualBio.trim(),
        githubUrl: manualGithub.trim() || undefined,
        customFields: {},
      },
    ]);
    setManualEmail('');
    setManualName('');
    setManualGithub('');
    setManualBio('');
    setStatusMsg('Recipient added.');
  };

  const handleQuickPasteImport = () => {
    setStatusMsg(null);
    if (pasteAnalysis.contacts.length === 0) {
      setStatusMsg(
        'No valid email addresses detected. Check your pasted text or try "AI Smart Parse (XPIKI)".',
      );
      return;
    }
    const count = pasteAnalysis.contacts.length;
    onImportContacts(pasteAnalysis.contacts);
    setPasteText('');
    setPasteHeaderOverride(undefined);
    setPasteColOverrides({});
    setStatusMsg(`Imported ${count} recipient(s) (${pasteAnalysis.formatLabel}).`);
  };

  const handleAiSmartParse = async () => {
    if (!pasteText.trim()) return;
    setAiParsing(true);
    setStatusMsg(null);
    try {
      const res = await bgApi.parseContactsWithAi(pasteText);
      if (!res.ok) {
        setStatusMsg(res.error || 'AI Smart Parse failed.');
        return;
      }
      const list = res.contacts ?? [];
      if (list.length === 0) {
        setStatusMsg('XPIKI AI did not find any valid email addresses in the pasted text.');
        return;
      }
      onImportContacts(list);
      setPasteText('');
      setPasteHeaderOverride(undefined);
      setPasteColOverrides({});
      setStatusMsg(`AI Smart Parse imported ${list.length} recipient(s).`);
    } catch (err) {
      setStatusMsg(`AI Smart Parse error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAiParsing(false);
    }
  };

  const handleFileSelection = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setStatusMsg(null);
    setWarnings([]);

    try {
      const fileArr = Array.from(files);
      const first = fileArr[0];
      if (fileArr.length === 1 && classifyFile(first.name) === 'spreadsheet') {
        const parsed = await parseSpreadsheetFile(first);
        setSpreadsheet(parsed);
        setMapping(parsed.suggestedMapping);
        setTab('spreadsheet');
        setStatusMsg(
          `Loaded "${parsed.fileName}" (${parsed.rows.length} rows). Confirm columns below.`,
        );
        return;
      }

      const collected: ExtractedContact[] = [];
      const warns: string[] = [];

      for (const f of fileArr) {
        if (classifyFile(f.name) === 'spreadsheet') {
          const parsed = await parseSpreadsheetFile(f);
          const mapped = mapSpreadsheetToContacts(parsed, parsed.suggestedMapping);
          if (mapped.length === 0) {
            warns.push(
              `${f.name}: Could not auto-detect an email column. Import it individually to map columns.`,
            );
          } else {
            collected.push(...mapped);
          }
        } else {
          const res = await parseDocumentFile(f, docMode);
          if (res.warning) warns.push(`${f.name}: ${res.warning}`);
          if (res.contacts.length === 0) {
            warns.push(`${f.name}: No text or email found.`);
          } else {
            collected.push(...res.contacts);
          }
        }
      }

      setWarnings(warns);
      if (collected.length > 0) {
        onImportContacts(collected);
        setStatusMsg(`Imported ${collected.length} contact(s) from ${fileArr.length} file(s).`);
      } else if (warns.length === 0) {
        setStatusMsg('No contacts could be extracted from the selected files.');
      }
    } catch (err) {
      setStatusMsg(`Import error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSheetChange = (sheetName: string) => {
    if (!spreadsheet?.rawBuffer) return;
    const updated = parseExcelBuffer(spreadsheet.rawBuffer, spreadsheet.fileName, sheetName);
    setSpreadsheet(updated);
    setMapping(updated.suggestedMapping);
  };

  const handleConfirmSpreadsheet = () => {
    if (!spreadsheet) return;
    if (!mapping.emailColumn) {
      setStatusMsg('Please select which column contains Email addresses.');
      return;
    }
    const contacts = mapSpreadsheetToContacts(spreadsheet, mapping);
    if (contacts.length === 0) {
      setStatusMsg('No valid email addresses found in the selected Email column.');
      return;
    }
    onImportContacts(contacts);
    setSpreadsheet(null);
    setStatusMsg(`Imported ${contacts.length} recipient(s) from spreadsheet.`);
  };

  const visiblePasteCols = pasteAnalysis.columns.filter((c) => c.nonEmptyCount > 0);

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="flex flex-wrap border-b border-slate-200 bg-slate-50 px-3 pt-2 gap-1">
        {[
          { id: 'spreadsheet', label: 'Excel / CSV', icon: FileSpreadsheet },
          { id: 'documents', label: 'Resumes & Docs (.pdf/.docx/.doc/.txt/.md)', icon: FileText },
          { id: 'manual', label: 'Add Single', icon: UserPlus },
          { id: 'paste', label: 'Quick Paste', icon: ClipboardPaste },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id as ImportTab);
                setStatusMsg(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 transition ${
                active
                  ? 'border-brand-600 text-brand-700 bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="p-4 space-y-3">
        {tab === 'spreadsheet' && (
          <div className="space-y-3">
            <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-6 cursor-pointer hover:border-brand-400 hover:bg-brand-50/30 transition">
              <Upload className="w-6 h-6 text-slate-400 mb-2" />
              <span className="text-sm font-medium text-slate-700">
                Drop or click to upload Excel / CSV / TSV
              </span>
              <span className="text-xs text-slate-500 mt-1">
                Supports .xlsx, .xls, .csv, .tsv — all extra columns become {'{{custom}}'} merge
                variables
              </span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv,.tsv"
                className="hidden"
                onChange={(e) => {
                  void handleFileSelection(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>

            {spreadsheet && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-800">
                    Map Columns — {spreadsheet.fileName} ({spreadsheet.rows.length} rows)
                  </div>
                  {spreadsheet.sheetNames.length > 1 && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-slate-600">Sheet:</span>
                      <select
                        value={spreadsheet.activeSheet}
                        onChange={(e) => handleSheetChange(e.target.value)}
                        className="border border-slate-300 rounded-md px-2 py-1 bg-white"
                      >
                        {spreadsheet.sheetNames.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Email Column *
                    </label>
                    <select
                      value={mapping.emailColumn}
                      onChange={(e) => setMapping({ ...mapping, emailColumn: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white"
                    >
                      <option value="">-- Select column --</option>
                      {spreadsheet.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Name Column
                    </label>
                    <select
                      value={mapping.nameColumn}
                      onChange={(e) => setMapping({ ...mapping, nameColumn: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white"
                    >
                      <option value="">(None)</option>
                      {spreadsheet.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      GitHub URL Column
                    </label>
                    <select
                      value={mapping.githubColumn ?? ''}
                      onChange={(e) => setMapping({ ...mapping, githubColumn: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white"
                    >
                      <option value="">(None)</option>
                      {spreadsheet.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Bio / Resume / Notes Column
                    </label>
                    <select
                      value={mapping.bioColumn}
                      onChange={(e) => setMapping({ ...mapping, bioColumn: e.target.value })}
                      className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm bg-white"
                    >
                      <option value="">(None)</option>
                      {spreadsheet.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setSpreadsheet(null)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmSpreadsheet}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Import {spreadsheet.rows.length} Rows
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'documents' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-medium text-slate-700">Extraction mode:</span>
              {[
                { id: 'auto', label: 'Auto-detect (Resume vs Contact List)' },
                { id: 'single_resume', label: 'Each file = 1 person Resume / Bio' },
                { id: 'contact_list', label: 'Contact list (multiple emails per file)' },
              ].map((m) => (
                <label key={m.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="docMode"
                    checked={docMode === m.id}
                    onChange={() => setDocMode(m.id as typeof docMode)}
                  />
                  <span>{m.label}</span>
                </label>
              ))}
            </div>

            <label className="flex flex-col items-center justify-center border-2 border-dashed border-slate-300 rounded-xl p-6 cursor-pointer hover:border-brand-400 hover:bg-brand-50/30 transition">
              <FileText className="w-6 h-6 text-slate-400 mb-2" />
              <span className="text-sm font-medium text-slate-700">
                Select one or multiple files (.pdf, .docx, .doc, .txt, .md, .xlsx, .csv)
              </span>
              <span className="text-xs text-slate-500 mt-1">
                Extracts email, name, and full bio/resume text 100% locally in Firefox
              </span>
              <input
                type="file"
                multiple
                accept={ALL_ACCEPTED_EXTENSIONS.join(',')}
                className="hidden"
                onChange={(e) => {
                  void handleFileSelection(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        )}

        {tab === 'manual' && (
          <form onSubmit={handleManualAdd} className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Recipient Email *
                </label>
                <input
                  type="email"
                  required
                  value={manualEmail}
                  onChange={(e) => setManualEmail(e.target.value)}
                  placeholder="jane.doe@company.com"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Recipient Name
                </label>
                <input
                  type="text"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Jane Doe"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  GitHub URL (Profile or Repo)
                </label>
                <input
                  type="text"
                  value={manualGithub}
                  onChange={(e) => setManualGithub(e.target.value)}
                  placeholder="https://github.com/janedoe"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Bio / Resume / Context (optional — used in Tailor Mode)
              </label>
              <textarea
                rows={3}
                value={manualBio}
                onChange={(e) => setManualBio(e.target.value)}
                placeholder="Paste LinkedIn bio, resume excerpt, or notes about this person..."
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 focus:border-brand-500 outline-none"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700"
              >
                <UserPlus className="w-3.5 h-3.5" />
                Add Recipient
              </button>
            </div>
          </form>
        )}

        {tab === 'paste' && (
          <div className="space-y-3">
            <textarea
              rows={6}
              value={pasteText}
              onChange={(e) => handlePasteTextChange(e.target.value)}
              placeholder={`Paste directly from Excel / Google Sheets, CSV, Markdown tables, Outlook To: lists, JSON, or multi-line cards:\n\nAdam Komosinski\tadam@gmail.com\tNew York, NY\t\tElectrical Engineering @ NYU\nJane Doe <jane@company.com>; Bob Smith <bob@acme.io>`}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono focus:ring-2 focus:ring-brand-500 outline-none"
            />

            {/* Live Auto-Detection & Column Override Preview */}
            {pasteText.trim().length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Table2 className="w-4 h-4 text-brand-600" />
                    <span className="font-semibold text-slate-800">
                      Detected: {pasteAnalysis.formatLabel}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        pasteAnalysis.contacts.length > 0
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {pasteAnalysis.contacts.length} recipient(s) recognized
                    </span>
                    {pasteAnalysis.skippedLines > 0 && (
                      <span className="text-[11px] text-slate-500">
                        ({pasteAnalysis.skippedLines} line(s) without email skipped)
                      </span>
                    )}
                  </div>

                  {pasteAnalysis.isTabular && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pasteAnalysis.hasHeaderRow}
                        onChange={(e) => setPasteHeaderOverride(e.target.checked)}
                      />
                      <span>First row is header</span>
                    </label>
                  )}
                </div>

                {/* Column Role Mapping Bar for Tabular Pastes */}
                {pasteAnalysis.isTabular && visiblePasteCols.length > 0 && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                    {visiblePasteCols.map((col) => (
                      <div
                        key={col.index}
                        className="bg-white border border-slate-200 rounded-lg p-2 space-y-1"
                      >
                        <div className="text-[10px] text-slate-500 truncate" title={col.sampleValues.join(' | ')}>
                          Col {col.index + 1}: <strong>{col.sampleValues[0]?.slice(0, 26) || '(empty)'}</strong>
                        </div>
                        <select
                          value={col.role}
                          onChange={(e) =>
                            setPasteColOverrides((prev) => ({
                              ...prev,
                              [col.index]: e.target.value as QuickPasteColumnRole,
                            }))
                          }
                          className="w-full border border-slate-300 rounded px-1.5 py-1 text-[11px] bg-white"
                        >
                          <option value="name">Name</option>
                          <option value="email">Email *</option>
                          <option value="github">GitHub URL</option>
                          <option value="bio">Bio / Resume</option>
                          <option value="location">Location ({'{{location}}'})</option>
                          <option value="custom">Custom Field</option>
                          <option value="ignore">Ignore</option>
                        </select>
                      </div>
                    ))}
                  </div>
                )}

                {/* Live 5-Row Preview Table */}
                {pasteAnalysis.contacts.length > 0 && (
                  <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-1.5 px-2.5">Name</th>
                          <th className="py-1.5 px-2.5">Email</th>
                          <th className="py-1.5 px-2.5">GitHub</th>
                          <th className="py-1.5 px-2.5">Extra / Location</th>
                          <th className="py-1.5 px-2.5">Bio / Resume</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pasteAnalysis.contacts.slice(0, 5).map((c, idx) => (
                          <tr key={idx}>
                            <td className="py-1.5 px-2.5 font-medium text-slate-800 whitespace-nowrap">
                              {c.name || <span className="text-slate-400 italic">—</span>}
                            </td>
                            <td className="py-1.5 px-2.5 font-mono text-brand-700 whitespace-nowrap">
                              {c.email}
                            </td>
                            <td className="py-1.5 px-2.5 font-mono text-purple-700 max-w-[160px] truncate">
                              {c.githubUrl ? (
                                c.githubUrl.replace(/^https?:\/\/(www\.)?/, '')
                              ) : (
                                <span className="text-slate-400 italic">—</span>
                              )}
                            </td>
                            <td className="py-1.5 px-2.5 text-slate-600 max-w-[140px] truncate">
                              {Object.entries(c.customFields)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join(', ') || '—'}
                            </td>
                            <td className="py-1.5 px-2.5 text-slate-600 max-w-[240px] truncate">
                              {c.bioText || <span className="text-slate-400 italic">—</span>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {pasteAnalysis.contacts.length > 5 && (
                      <div className="px-2.5 py-1 text-[10px] text-slate-500 bg-slate-50 border-t border-slate-100">
                        + {pasteAnalysis.contacts.length - 5} more recipient(s) ready to import
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={aiParsing || !pasteText.trim()}
                onClick={() => void handleAiSmartParse()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100 disabled:opacity-50"
                title="Use XPIKI AI to extract recipients from heavily unstructured text"
              >
                {aiParsing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                AI Smart Parse (XPIKI)
              </button>

              <button
                type="button"
                disabled={pasteAnalysis.contacts.length === 0}
                onClick={handleQuickPasteImport}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Add {pasteAnalysis.contacts.length > 0 ? pasteAnalysis.contacts.length : ''}{' '}
                Recipient(s)
              </button>
            </div>
          </div>
        )}

        {busy && <div className="text-xs text-brand-600 font-medium">Parsing files...</div>}

        {statusMsg && (
          <div className="text-xs text-slate-700 bg-slate-100 border border-slate-200 rounded-lg px-3 py-2">
            {statusMsg}
          </div>
        )}

        {warnings.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1">
            {warnings.map((w, idx) => (
              <div key={idx} className="text-xs text-amber-800 flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
