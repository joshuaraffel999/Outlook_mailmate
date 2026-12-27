import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { extractGitHubUrlFromText, parseGitHubUrl } from '../../background/githubClient';
import { isValidEmail, normalizeEmail, type ExtractedContact } from './contactExtractor';

export interface ColumnMapping {
  emailColumn: string;
  nameColumn: string;
  bioColumn: string;
  githubColumn?: string;
}

export interface ParsedSpreadsheet {
  fileName: string;
  sheetNames: string[];
  activeSheet: string;
  headers: string[];
  rows: Record<string, string>[];
  suggestedMapping: ColumnMapping;
  rawBuffer?: ArrayBuffer;
}

export function autoSuggestColumnMapping(headers: string[]): ColumnMapping {
  const lowerMap = headers.map((h) => ({ orig: h, lower: h.trim().toLowerCase() }));

  const findMatch = (patterns: RegExp[]): string => {
    for (const pat of patterns) {
      const hit = lowerMap.find((h) => pat.test(h.lower));
      if (hit) return hit.orig;
    }
    return '';
  };

  const emailColumn = findMatch([/^e[\-_ ]?mail$/, /e[\-_ ]?mail/, /^mail$/, /address/]);
  const nameColumn = findMatch([/^full[\-_ ]?name$/, /^name$/, /first[\-_ ]?name/, /recipient/, /person/, /contact/]);
  const bioColumn = findMatch([/bio/, /resume/, /cv/, /profile/, /summary/, /about/, /notes?/, /background/, /description/]);
  const githubColumn = findMatch([/github/, /^git$/, /repo/, /portfolio/]);

  return { emailColumn, nameColumn, bioColumn, githubColumn };
}

function normalizeRows(rawRows: Record<string, unknown>[]): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const headerSet = new Set<string>();
  const rows: Record<string, string>[] = [];

  for (const raw of rawRows) {
    const clean: Record<string, string> = {};
    let hasAnyValue = false;
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k).trim();
      if (!key) continue;
      headerSet.add(key);
      const val = v === null || v === undefined ? '' : String(v).trim();
      if (val) hasAnyValue = true;
      clean[key] = val;
    }
    if (hasAnyValue) {
      rows.push(clean);
    }
  }

  return { headers: Array.from(headerSet), rows };
}

export function parseCsvOrTsvText(text: string, fileName: string): ParsedSpreadsheet {
  const delimiter = fileName.toLowerCase().endsWith('.tsv') ? '\t' : undefined;
  const parsed = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: true,
    delimiter,
  });

  const { headers, rows } = normalizeRows(parsed.data);
  return {
    fileName,
    sheetNames: ['Sheet1'],
    activeSheet: 'Sheet1',
    headers,
    rows,
    suggestedMapping: autoSuggestColumnMapping(headers),
  };
}

export function parseExcelBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  requestedSheet?: string,
): ParsedSpreadsheet {
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetNames = workbook.SheetNames;
  const activeSheet =
    requestedSheet && sheetNames.includes(requestedSheet) ? requestedSheet : sheetNames[0] ?? 'Sheet1';
  const sheet = workbook.Sheets[activeSheet];
  const rawRows = sheet
    ? XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
    : [];

  const { headers, rows } = normalizeRows(rawRows);
  return {
    fileName,
    sheetNames,
    activeSheet,
    headers,
    rows,
    suggestedMapping: autoSuggestColumnMapping(headers),
    rawBuffer: buffer,
  };
}

export function mapSpreadsheetToContacts(
  spreadsheet: ParsedSpreadsheet,
  mapping: ColumnMapping,
): ExtractedContact[] {
  const contacts: ExtractedContact[] = [];

  for (const row of spreadsheet.rows) {
    const rawEmail = mapping.emailColumn ? (row[mapping.emailColumn] ?? '') : '';
    const email = normalizeEmail(rawEmail);
    if (!email || !isValidEmail(email)) continue;

    const name = mapping.nameColumn ? (row[mapping.nameColumn] ?? '').trim() : '';
    const bioText = mapping.bioColumn ? (row[mapping.bioColumn] ?? '').trim() : '';
    const rawGithub = mapping.githubColumn ? (row[mapping.githubColumn] ?? '').trim() : '';
    const githubUrl =
      (rawGithub ? parseGitHubUrl(rawGithub)?.normalizedUrl || rawGithub : '') ||
      extractGitHubUrlFromText(bioText) ||
      undefined;

    const customFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      if (
        k === mapping.emailColumn ||
        k === mapping.nameColumn ||
        k === mapping.bioColumn ||
        (mapping.githubColumn && k === mapping.githubColumn)
      ) {
        continue;
      }
      if (v) {
        customFields[k] = v;
      }
    }

    contacts.push({
      email,
      name,
      bioText,
      githubUrl,
      sourceFileName: spreadsheet.fileName,
      customFields,
    });
  }

  return contacts;
}
