import Papa from 'papaparse';
import { extractGitHubUrlFromText, parseGitHubUrl } from '../../background/githubClient';
import {
  isValidEmail,
  normalizeEmail,
  type ExtractedContact,
} from './contactExtractor';

export type QuickPasteFormat =
  | 'tsv'
  | 'csv'
  | 'semicolon'
  | 'markdown_table'
  | 'pipe'
  | 'multispace'
  | 'json'
  | 'cards'
  | 'email_list'
  | 'freeform';

export type QuickPasteColumnRole =
  | 'email'
  | 'name'
  | 'bio'
  | 'github'
  | 'location'
  | 'custom'
  | 'ignore';

export interface QuickPasteColumnInfo {
  index: number;
  label: string;
  role: QuickPasteColumnRole;
  customKey: string;
  nonEmptyCount: number;
  sampleValues: string[];
}

export interface QuickPasteAnalysis {
  format: QuickPasteFormat;
  formatLabel: string;
  isTabular: boolean;
  hasHeaderRow: boolean;
  columns: QuickPasteColumnInfo[];
  /** All parsed rows including header if hasHeaderRow === true */
  allTableRows: string[][];
  /** Data rows only (header excluded when hasHeaderRow === true) */
  tableRows: string[][];
  contacts: ExtractedContact[];
  skippedLines: number;
}

const EMAIL_TOKEN_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

const HEADER_KEYWORDS = new Set([
  'name',
  'full name',
  'fullname',
  'first name',
  'firstname',
  'last name',
  'email',
  'e-mail',
  'mail',
  'email address',
  'location',
  'city',
  'state',
  'country',
  'region',
  'address',
  'bio',
  'resume',
  'cv',
  'about',
  'summary',
  'notes',
  'note',
  'description',
  'profile',
  'company',
  'organization',
  'org',
  'title',
  'role',
  'position',
  'phone',
  'linkedin',
  'github',
  'website',
]);

const US_STATES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
  'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
  'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
]);

const COMMON_LOCATIONS_RE =
  /\b(new york|seattle|san francisco|los angeles|chicago|boston|austin|london|toronto|berlin|paris|tokyo|singapore|sydney|united states|usa|uk|canada|india|germany|remote|brooklyn|bronx|rochester|albany|bellevue|redmond|spokane|utica|kingston|new rochelle)\b/i;

export function sanitizePastedText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n?/g, '\n');
}

export function extractCleanEmail(cell: string, strictCellOnly = false): string | null {
  const cleaned = cell
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^<(.+)>$/, '$1')
    .replace(/^["']|["']$/g, '')
    .trim();

  if (isValidEmail(cleaned)) {
    return normalizeEmail(cleaned);
  }

  if (strictCellOnly) {
    // Allow "Email: x@y.com" or short "<x@y.com>" in strict table mode, not multi-field blobs
    const labeled = cleaned.match(/^(?:e-?mail\s*:\s*)?<?([^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,})>?$/i);
    if (labeled && isValidEmail(labeled[1])) {
      return normalizeEmail(labeled[1]);
    }
    return null;
  }

  // Handle freeform cell containing "Name <email@domain.com>" or "Email: email@domain.com"
  const match = cleaned.match(EMAIL_TOKEN_RE);
  if (match && match.length === 1) {
    const candidate = normalizeEmail(match[0]);
    if (isValidEmail(candidate)) return candidate;
  }
  return null;
}

function isDecorativeRule(line: string): boolean {
  const t = line.trim();
  return t.length >= 3 && /^[=\-*_~#]{3,}$/.test(t);
}

function isLocationLike(val: string): boolean {
  const t = val.trim();
  if (!t || t.length > 52) return false;
  if (/[.!?]{1}\s+\w/.test(t)) return false; // Multi-sentence bio, not location
  // Pattern: "City, ST" or "City, ST, 12222" or "City ST"
  const commaState = t.match(/,\s*([A-Z]{2})(?:[,\s]+\d{5})?$/);
  if (commaState && US_STATES.has(commaState[1])) return true;
  const spaceState = t.match(/\s+([A-Z]{2})(?:\s+\d{5})?$/);
  if (spaceState && US_STATES.has(spaceState[1])) return true;
  if (COMMON_LOCATIONS_RE.test(t) && t.split(/\s+/).length <= 6) return true;
  return false;
}

function normalizeCustomKey(label: string, index: number): string {
  const clean = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || `column_${index + 1}`;
}

function looksLikeHeaderRow(row: string[]): boolean {
  const nonEmpty = row.map((c) => c.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return false;
  // If any cell contains an email address, it's definitely a data row
  if (nonEmpty.some((c) => extractCleanEmail(c) !== null)) return false;
  const keywordHits = nonEmpty.filter((c) => HEADER_KEYWORDS.has(c.toLowerCase())).length;
  return keywordHits >= Math.min(2, nonEmpty.length);
}

export function detectTableColumns(
  allRows: string[][],
  forceHeaderRow?: boolean,
): {
  hasHeaderRow: boolean;
  columns: QuickPasteColumnInfo[];
  tableRows: string[][];
} {
  const maxCols = allRows.reduce((m, r) => Math.max(m, r.length), 0);
  const padded = allRows.map((r) => {
    const copy = r.map((c) => (c ?? '').trim());
    while (copy.length < maxCols) copy.push('');
    return copy;
  });

  const hasHeaderRow =
    forceHeaderRow !== undefined
      ? forceHeaderRow
      : padded.length >= 2 && looksLikeHeaderRow(padded[0]);
  const headerRow = hasHeaderRow ? padded[0] : null;
  const tableRows = hasHeaderRow ? padded.slice(1) : padded;

  // Compute per-column statistics
  const stats = Array.from({ length: maxCols }, (_, idx) => {
    const vals = tableRows.map((r) => r[idx] ?? '').filter((v) => v.length > 0);
    const emailHits = vals.filter((v) => extractCleanEmail(v, true) !== null).length;
    const githubHits = vals.filter((v) => parseGitHubUrl(v) !== null).length;
    const locationHits = vals.filter((v) => isLocationLike(v)).length;
    const avgLen = vals.length > 0 ? vals.reduce((s, v) => s + v.length, 0) / vals.length : 0;
    const maxLen = vals.reduce((m, v) => Math.max(m, v.length), 0);
    const header = headerRow?.[idx]?.trim() ?? '';
    return {
      idx,
      header,
      vals,
      nonEmptyCount: vals.length,
      emailHits,
      githubHits,
      locationHits,
      avgLen,
      maxLen,
    };
  });

  // 1. Identify Email column
  let emailCol = -1;
  let bestEmailHits = 0;
  for (const s of stats) {
    if (s.emailHits > bestEmailHits) {
      bestEmailHits = s.emailHits;
      emailCol = s.idx;
    }
  }

  // 1b. Identify GitHub URL column (header match or >=40% values are valid github.com URLs)
  let githubCol = -1;
  for (const s of stats) {
    if (s.idx === emailCol || s.nonEmptyCount === 0) continue;
    if (/github|repo/i.test(s.header)) {
      githubCol = s.idx;
      break;
    }
  }
  if (githubCol === -1) {
    const ghCandidates = stats
      .filter(
        (s) =>
          s.idx !== emailCol &&
          s.nonEmptyCount > 0 &&
          s.githubHits > 0 &&
          s.githubHits / s.nonEmptyCount >= 0.4,
      )
      .sort((a, b) => b.githubHits - a.githubHits);
    if (ghCandidates.length > 0) {
      githubCol = ghCandidates[0].idx;
    }
  }

  // 2. Identify Name column
  let nameCol = -1;
  // First try header match
  for (const s of stats) {
    if (s.idx === emailCol || s.idx === githubCol || s.nonEmptyCount === 0) continue;
    if (/^(full[\s_-]*)?name$|^contact$|^person$|^recipient$/i.test(s.header)) {
      nameCol = s.idx;
      break;
    }
  }
  // Fallback heuristic: prefer short non-location column immediately before email (or first short column)
  if (nameCol === -1) {
    const candidates = stats.filter(
      (s) =>
        s.idx !== emailCol &&
        s.idx !== githubCol &&
        s.nonEmptyCount > 0 &&
        s.avgLen <= 35 &&
        s.locationHits / s.nonEmptyCount < 0.65,
    );
    if (candidates.length > 0) {
      const beforeEmail = candidates.find((s) => s.idx < emailCol);
      nameCol = (beforeEmail ?? candidates[0]).idx;
    }
  }

  // 3. Identify Location column (if distinct from name, email, github)
  let locationCol = -1;
  for (const s of stats) {
    if (s.idx === emailCol || s.idx === nameCol || s.idx === githubCol || s.nonEmptyCount === 0)
      continue;
    if (/^(location|city|state|region|country|address)$/i.test(s.header)) {
      locationCol = s.idx;
      break;
    }
  }
  if (locationCol === -1) {
    const locCandidates = stats.filter(
      (s) =>
        s.idx !== emailCol &&
        s.idx !== nameCol &&
        s.idx !== githubCol &&
        s.nonEmptyCount > 0 &&
        s.locationHits / s.nonEmptyCount >= 0.45 &&
        s.avgLen <= 40,
    );
    if (locCandidates.length > 0) {
      locationCol = locCandidates[0].idx;
    }
  }

  // 4. Identify Bio / Resume column
  let bioCol = -1;
  for (const s of stats) {
    if (
      s.idx === emailCol ||
      s.idx === nameCol ||
      s.idx === githubCol ||
      s.idx === locationCol ||
      s.nonEmptyCount === 0
    ) {
      continue;
    }
    if (/^(bio|resume|cv|about|summary|description|notes?|profile|background|headline)$/i.test(s.header)) {
      bioCol = s.idx;
      break;
    }
  }
  if (bioCol === -1) {
    const remaining = stats
      .filter(
        (s) =>
          s.idx !== emailCol &&
          s.idx !== nameCol &&
          s.idx !== githubCol &&
          s.idx !== locationCol &&
          s.nonEmptyCount > 0,
      )
      .sort((a, b) => b.avgLen - a.avgLen);
    if (remaining.length > 0) {
      bioCol = remaining[0].idx;
    }
  }

  const columns: QuickPasteColumnInfo[] = stats.map((s) => {
    let role: QuickPasteColumnRole = 'ignore';
    let label = s.header || `Column ${s.idx + 1}`;
    let customKey = normalizeCustomKey(s.header || `column_${s.idx + 1}`, s.idx);

    if (s.nonEmptyCount === 0) {
      role = 'ignore';
      label = s.header || `Empty Col ${s.idx + 1}`;
    } else if (s.idx === emailCol) {
      role = 'email';
      label = s.header || 'Email';
    } else if (s.idx === githubCol) {
      role = 'github';
      label = s.header || 'GitHub URL';
      customKey = 'github';
    } else if (s.idx === nameCol) {
      role = 'name';
      label = s.header || 'Name';
    } else if (s.idx === bioCol) {
      role = 'bio';
      label = s.header || 'Bio / Resume';
    } else if (s.idx === locationCol) {
      role = 'location';
      label = s.header || 'Location';
      customKey = s.header ? normalizeCustomKey(s.header, s.idx) : 'location';
    } else {
      role = 'custom';
      label = s.header || `Extra ${s.idx + 1}`;
    }

    return {
      index: s.idx,
      label,
      role,
      customKey,
      nonEmptyCount: s.nonEmptyCount,
      sampleValues: s.vals.slice(0, 3),
    };
  });

  return { hasHeaderRow, columns, tableRows };
}

export function buildContactsFromTable(
  tableRows: string[][],
  columns: QuickPasteColumnInfo[],
): { contacts: ExtractedContact[]; skippedLines: number } {
  const emailCols = columns.filter((c) => c.role === 'email');
  const nameCols = columns.filter((c) => c.role === 'name');
  const bioCols = columns.filter((c) => c.role === 'bio');
  const githubCols = columns.filter((c) => c.role === 'github');
  const customCols = columns.filter((c) => c.role === 'location' || c.role === 'custom');

  const contacts: ExtractedContact[] = [];
  let skippedLines = 0;

  for (const row of tableRows) {
    if (row.every((c) => !c.trim())) continue;

    let email: string | null = null;
    for (const ec of emailCols) {
      const candidate = extractCleanEmail(row[ec.index] ?? '');
      if (candidate) {
        email = candidate;
        break;
      }
    }
    if (!email) {
      for (const cell of row) {
        const candidate = extractCleanEmail(cell);
        if (candidate) {
          email = candidate;
          break;
        }
      }
    }

    if (!email) {
      skippedLines++;
      continue;
    }

    const name = nameCols
      .map((c) => (row[c.index] ?? '').trim())
      .filter(Boolean)
      .join(' ');

    const bioText = bioCols
      .map((c) => (row[c.index] ?? '').trim())
      .filter(Boolean)
      .join('\n');

    let githubUrl: string | undefined;
    for (const gc of githubCols) {
      const rawGh = (row[gc.index] ?? '').trim();
      if (rawGh) {
        githubUrl = parseGitHubUrl(rawGh)?.normalizedUrl || rawGh;
        break;
      }
    }
    if (!githubUrl && bioText) {
      githubUrl = extractGitHubUrlFromText(bioText) || undefined;
    }

    const customFields: Record<string, string> = {};
    for (const cc of customCols) {
      const val = (row[cc.index] ?? '').trim();
      if (val) {
        customFields[cc.customKey || cc.label] = val;
      }
    }

    contacts.push({
      email,
      name,
      bioText,
      ...(githubUrl ? { githubUrl } : {}),
      customFields,
    });
  }

  return { contacts, skippedLines };
}

function tryParseJsonContacts(text: string): QuickPasteAnalysis | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null
      ? [parsed]
      : null;
    if (!arr || arr.length === 0) return null;

    const contacts: ExtractedContact[] = [];
    let skippedLines = 0;

    for (const item of arr) {
      if (typeof item !== 'object' || item === null) {
        skippedLines++;
        continue;
      }
      const record = item as Record<string, unknown>;
      let email = '';
      let name = '';
      let bioText = '';
      const customFields: Record<string, string> = {};

      for (const [k, rawVal] of Object.entries(record)) {
        const val = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
        if (!val) continue;
        const lk = k.toLowerCase();
        if (!email && (/email|mail/.test(lk) || isValidEmail(val))) {
          const clean = extractCleanEmail(val);
          if (clean) {
            email = clean;
            continue;
          }
        }
        if (!name && /^(full[\s_-]*)?name$|^contact$|^person$/.test(lk)) {
          name = val;
          continue;
        }
        if (!bioText && /bio|resume|cv|about|summary|notes?|description|profile/.test(lk)) {
          bioText = val;
          continue;
        }
        customFields[normalizeCustomKey(k, 0)] = val;
      }

      if (email) {
        contacts.push({ email, name, bioText, customFields });
      } else {
        skippedLines++;
      }
    }

    if (contacts.length === 0) return null;
    return {
      format: 'json',
      formatLabel: 'JSON array',
      isTabular: false,
      hasHeaderRow: false,
      columns: [],
      allTableRows: [],
      tableRows: [],
      contacts,
      skippedLines,
    };
  } catch {
    return null;
  }
}

function tryParseDelimitedTable(
  text: string,
  delimiter: '\t' | ',' | ';' | '|',
  format: QuickPasteFormat,
  formatLabel: string,
): QuickPasteAnalysis | null {
  const filteredText = text
    .split('\n')
    .filter((l) => !isDecorativeRule(l))
    .join('\n')
    .trim();
  if (!filteredText) return null;

  let rows: string[][] = [];

  if (delimiter === '|') {
    const rawLines = filteredText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const isMarkdownSep = (l: string) => /^\|?[\s:]*-{2,}[\s:]*(?:\|[\s:]*-{2,}[\s:]*)+\|?$/.test(l);
    const dataLines = rawLines.filter((l) => !isMarkdownSep(l));
    if (dataLines.length === 0) return null;

    rows = dataLines.map((line) => {
      const stripped = line.replace(/^\|/, '').replace(/\|$/, '');
      return stripped.split('|').map((c) => c.trim());
    });
  } else {
    const parsed = Papa.parse<string[]>(filteredText, {
      delimiter,
      skipEmptyLines: 'greedy',
    });
    rows = (parsed.data ?? []).filter((r) => Array.isArray(r) && r.some((c) => (c ?? '').trim()));
  }

  if (rows.length === 0) return null;
  const multiColRows = rows.filter((r) => r.length >= 2).length;
  if (multiColRows === 0) return null;

  const { hasHeaderRow, columns, tableRows } = detectTableColumns(rows);
  const emailCol = columns.find((c) => c.role === 'email');
  if (!emailCol) return null;

  const { contacts, skippedLines } = buildContactsFromTable(tableRows, columns);
  if (contacts.length === 0) return null;

  return {
    format,
    formatLabel,
    isTabular: true,
    hasHeaderRow,
    columns,
    allTableRows: rows,
    tableRows,
    contacts,
    skippedLines,
  };
}

function tryParseMultiSpaceTable(text: string): QuickPasteAnalysis | null {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isDecorativeRule(l));

  if (lines.length === 0) return null;
  const rows = lines.map((l) => l.split(/\s{2,}/).map((c) => c.trim()));
  const multiColCount = rows.filter((r) => r.length >= 2).length;
  if (multiColCount < Math.ceil(rows.length * 0.5)) return null;

  const { hasHeaderRow, columns, tableRows } = detectTableColumns(rows);
  if (!columns.some((c) => c.role === 'email')) return null;

  const { contacts, skippedLines } = buildContactsFromTable(tableRows, columns);
  if (contacts.length === 0) return null;

  return {
    format: 'multispace',
    formatLabel: 'Space-aligned columns',
    isTabular: true,
    hasHeaderRow,
    columns,
    allTableRows: rows,
    tableRows,
    contacts,
    skippedLines,
  };
}

function tryParseEmailClientList(text: string): QuickPasteAnalysis | null {
  // Detects Outlook/Gmail To/CC style lists with multiple emails on a line:
  // e.g. `Alice Smith <alice@x.com>; "Bob, Jr." <bob@y.com>, carol@z.com`
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isDecorativeRule(l));

  const hasMultiEmailLine = lines.some((l) => (l.match(EMAIL_TOKEN_RE)?.length ?? 0) >= 2);
  if (!hasMultiEmailLine) return null;

  const contacts: ExtractedContact[] = [];
  const joined = lines.join('; ');
  // Split on semicolons or commas outside quotes
  const segments: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && (ch === ';' || ch === ',')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) segments.push(current.trim());

  for (const seg of segments) {
    const angle = seg.match(/^([^<]*?)<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,})\s*>$/);
    if (angle) {
      const email = normalizeEmail(angle[2]);
      const name = angle[1].trim().replace(/^["']|["']$/g, '').trim();
      contacts.push({ email, name, bioText: '', customFields: {} });
      continue;
    }
    const clean = extractCleanEmail(seg);
    if (clean) {
      const name = seg
        .replace(new RegExp(clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '')
        .replace(/^["'<(\s]+|["'>)\s]+$/g, '')
        .trim();
      contacts.push({ email: clean, name, bioText: '', customFields: {} });
    }
  }

  if (contacts.length === 0) return null;
  return {
    format: 'email_list',
    formatLabel: 'Email recipient list',
    isTabular: false,
    hasHeaderRow: false,
    columns: [],
    allTableRows: [],
    tableRows: [],
    contacts,
    skippedLines: 0,
  };
}

function tryParseMultiLineCards(text: string): QuickPasteAnalysis | null {
  // Split into blocks by blank lines or decorative rules
  const blocks = text
    .split(/\n(?:\s*\n|\s*[=\-*_]{3,}\s*\n)+/)
    .map((b) => b.trim())
    .filter(Boolean);

  // Only treat as multi-line cards if there are multi-line blocks with 1 email per block
  const multiLineEmailBlocks = blocks.filter((b) => {
    const lines = b.split('\n').filter((l) => l.trim());
    const emails = b.match(EMAIL_TOKEN_RE) ?? [];
    return lines.length >= 2 && emails.length === 1;
  });

  if (multiLineEmailBlocks.length === 0) return null;
  // Don't hijack single-line lists where there just happened to be 1 blank line
  const singleLineEmailCount = text
    .split('\n')
    .filter((l) => (l.match(EMAIL_TOKEN_RE)?.length ?? 0) >= 1).length;
  if (multiLineEmailBlocks.length < singleLineEmailCount * 0.6) return null;

  const contacts: ExtractedContact[] = [];
  let skippedLines = 0;

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !isDecorativeRule(l));

    let email = '';
    let name = '';
    const bioLines: string[] = [];
    const customFields: Record<string, string> = {};

    for (const line of lines) {
      // Check explicit Key: Value lines
      const kv = line.match(/^([A-Za-z][A-Za-z0-9 _\-]{1,22})\s*:\s*(.+)$/);
      if (kv) {
        const key = kv[1].trim().toLowerCase();
        const val = kv[2].trim();
        if (/email|mail/.test(key)) {
          const c = extractCleanEmail(val);
          if (c) {
            email = c;
            continue;
          }
        }
        if (/^(full[\s_-]*)?name$|person|contact/.test(key)) {
          name = val;
          continue;
        }
        if (/bio|resume|about|summary|notes?|description|profile/.test(key)) {
          bioLines.push(val);
          continue;
        }
        if (/location|city|company|org|role|title|phone|linkedin|website/.test(key)) {
          customFields[normalizeCustomKey(key, 0)] = val;
          continue;
        }
      }

      const cleanEmail = extractCleanEmail(line);
      if (!email && cleanEmail) {
        email = cleanEmail;
        // If line was "Name <email>" extract name too
        const angle = line.match(/^([^<]+?)\s*<[^>]+>/);
        if (!name && angle) {
          name = angle[1].replace(/^["']|["']$/g, '').trim();
        }
        continue;
      }

      if (!name && line.length <= 50 && !isLocationLike(line) && !/[.!?]\s/.test(line)) {
        name = line.replace(/^[-•*]\s*/, '').trim();
      } else if (!customFields.location && isLocationLike(line)) {
        customFields.location = line;
      } else {
        bioLines.push(line);
      }
    }

    if (email) {
      contacts.push({
        email,
        name,
        bioText: bioLines.join('\n'),
        customFields,
      });
    } else {
      skippedLines++;
    }
  }

  if (contacts.length === 0) return null;
  return {
    format: 'cards',
    formatLabel: 'Multi-line contact cards',
    isTabular: false,
    hasHeaderRow: false,
    columns: [],
    allTableRows: [],
    tableRows: [],
    contacts,
    skippedLines,
  };
}

function parseFreeformLines(text: string): QuickPasteAnalysis {
  const lines = text.split('\n');
  const contacts: ExtractedContact[] = [];
  let skippedLines = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || isDecorativeRule(line)) continue;

    // Pattern 1: "Name <email@domain.com>" with optional trailing bio
    const angle = line.match(
      /^([^<]+?)\s*<\s*([^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,})\s*>(?:[,|\-–—:]\s*(.*))?$/,
    );
    if (angle) {
      contacts.push({
        email: normalizeEmail(angle[2]),
        name: angle[1].replace(/^[-•*"'\s]+|["'\s]+$/g, '').trim(),
        bioText: (angle[3] ?? '').trim(),
        customFields: {},
      });
      continue;
    }

    // Pattern 2: Find email anywhere in line, split before (name) and after (bio)
    const match = line.match(EMAIL_TOKEN_RE);
    if (match && match.length > 0) {
      const rawEmail = match[0];
      const idx = line.indexOf(rawEmail);
      const before = line
        .slice(0, idx)
        .replace(/mailto:/gi, '')
        .replace(/^[\s\-•*:,;|()<>"]+|[,\s\-•*:;|()<>"]+$/g, '')
        .trim();
      const after = line
        .slice(idx + rawEmail.length)
        .replace(/^[\s\-•*:,;|()<>"]+/, '')
        .trim();

      let name = '';
      let bioText = '';
      if (before && before.length <= 55) {
        name = before;
        bioText = after;
      } else if (!before && after) {
        if (after.length <= 45 && !/[.!?]/.test(after)) {
          name = after;
        } else {
          bioText = after;
        }
      } else {
        bioText = [before, after].filter(Boolean).join(' — ');
      }

      contacts.push({
        email: normalizeEmail(rawEmail),
        name,
        bioText,
        customFields: {},
      });
    } else {
      skippedLines++;
    }
  }

  return {
    format: 'freeform',
    formatLabel: 'Freeform lines',
    isTabular: false,
    hasHeaderRow: false,
    columns: [],
    allTableRows: [],
    tableRows: [],
    contacts,
    skippedLines,
  };
}

/**
 * Smart multi-style Quick Paste analyzer.
 * Handles TSV (Excel/Google Sheets with empty columns & multi-line cells),
 * CSV, semicolon tables, Markdown/pipe tables, multi-space columns, JSON arrays,
 * Outlook/Gmail recipient lists, multi-line contact cards, and freeform lines.
 */
export function analyzeQuickPaste(raw: string): QuickPasteAnalysis {
  const cleaned = sanitizePastedText(raw);
  if (!cleaned.trim()) {
    return {
      format: 'freeform',
      formatLabel: 'Empty',
      isTabular: false,
      hasHeaderRow: false,
      columns: [],
      allTableRows: [],
      tableRows: [],
      contacts: [],
      skippedLines: 0,
    };
  }

  // 1. JSON array/object
  const jsonRes = tryParseJsonContacts(cleaned);
  if (jsonRes) return jsonRes;

  // 2. Tab-separated table (Excel / Google Sheets / Notion) — checked BEFORE pipes & commas
  // so bios containing `|` or locations containing `,` never break TSV parsing!
  if (cleaned.includes('\t')) {
    const tsvRes = tryParseDelimitedTable(cleaned, '\t', 'tsv', 'Tab-separated table (Excel / Sheets)');
    if (tsvRes) return tsvRes;
  }

  // 3. Markdown table (has pipe separator row `|---|---|`)
  if (/^\|?[\s:]*-{2,}[\s:]*(?:\|[\s:]*-{2,}[\s:]*)+\|?$/m.test(cleaned)) {
    const mdRes = tryParseDelimitedTable(cleaned, '|', 'markdown_table', 'Markdown table');
    if (mdRes) return mdRes;
  }

  // 4. Multi-recipient Outlook/Gmail list on single line (check before CSV/semicolon)
  const emailListRes = tryParseEmailClientList(cleaned);
  if (emailListRes) return emailListRes;

  // 5. Pipe-separated rows (only if >= 50% of non-empty lines have pipes)
  const nonEmptyLines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isDecorativeRule(l));
  if (
    nonEmptyLines.length > 0 &&
    nonEmptyLines.filter((l) => l.includes('|')).length >= Math.ceil(nonEmptyLines.length * 0.6)
  ) {
    const pipeRes = tryParseDelimitedTable(cleaned, '|', 'pipe', 'Pipe-separated table');
    if (pipeRes) return pipeRes;
  }

  // 6. Semicolon-separated table
  if (
    nonEmptyLines.length > 0 &&
    nonEmptyLines.filter((l) => l.includes(';')).length >= Math.ceil(nonEmptyLines.length * 0.6)
  ) {
    const semiRes = tryParseDelimitedTable(cleaned, ';', 'semicolon', 'Semicolon-separated table');
    if (semiRes) return semiRes;
  }

  // 7. CSV table (quote-aware via PapaParse)
  if (
    nonEmptyLines.length > 0 &&
    nonEmptyLines.filter((l) => l.includes(',')).length >= Math.ceil(nonEmptyLines.length * 0.5)
  ) {
    const csvRes = tryParseDelimitedTable(cleaned, ',', 'csv', 'Comma-separated (CSV)');
    if (csvRes) return csvRes;
  }

  // 8. Space-aligned columns (2+ spaces separating fields)
  const spaceRes = tryParseMultiSpaceTable(cleaned);
  if (spaceRes) return spaceRes;

  // 9. Multi-line contact cards / Key-Value blocks
  const cardRes = tryParseMultiLineCards(cleaned);
  if (cardRes) return cardRes;

  // 10. Freeform line-by-line fallback
  return parseFreeformLines(cleaned);
}
