import { extractContactsSmartFromText, type ExtractedContact } from './contactExtractor';
import { extractDocumentText } from './document';
import {
  parseCsvOrTsvText,
  parseExcelBuffer,
  type ParsedSpreadsheet,
} from './spreadsheet';

export type SupportedFileCategory = 'spreadsheet' | 'document';

export const ACCEPTED_SPREADSHEET_EXTENSIONS = ['.xlsx', '.xls', '.csv', '.tsv'];
export const ACCEPTED_DOCUMENT_EXTENSIONS = ['.txt', '.md', '.docx', '.pdf', '.doc'];
export const ALL_ACCEPTED_EXTENSIONS = [
  ...ACCEPTED_SPREADSHEET_EXTENSIONS,
  ...ACCEPTED_DOCUMENT_EXTENSIONS,
];

export function classifyFile(fileName: string): SupportedFileCategory {
  const lower = fileName.toLowerCase();
  if (ACCEPTED_SPREADSHEET_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return 'spreadsheet';
  }
  return 'document';
}

export async function parseSpreadsheetFile(file: File): Promise<ParsedSpreadsheet> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const text = await file.text();
    return parseCsvOrTsvText(text, file.name);
  }
  const buffer = await file.arrayBuffer();
  return parseExcelBuffer(buffer, file.name);
}

export async function parseDocumentFile(
  file: File,
  mode: 'auto' | 'contact_list' | 'single_resume' = 'auto',
): Promise<{ contacts: ExtractedContact[]; warning?: string; rawText: string }> {
  const doc = await extractDocumentText(file);
  const contacts = extractContactsSmartFromText(doc.text, doc.fileName, mode);
  return {
    contacts,
    warning: doc.warning,
    rawText: doc.text,
  };
}

export * from './contactExtractor';
export * from './quickPaste';
export * from './spreadsheet';
export * from './document';
