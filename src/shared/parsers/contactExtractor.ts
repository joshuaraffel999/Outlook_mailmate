import { extractGitHubUrlFromText } from '../../background/githubClient';
import { analyzeQuickPaste } from './quickPaste';

export interface ExtractedContact {
  email: string;
  name: string;
  bioText: string;
  githubUrl?: string;
  sourceFileName?: string;
  customFields: Record<string, string>;
}

const EMAIL_STRICT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_GLOBAL_RE = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

export function isValidEmail(email: string): boolean {
  return EMAIL_STRICT_RE.test(email.trim());
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '';
  if (!local) return '';
  return local
    .replace(/[._+\-]+/g, ' ')
    .replace(/\d+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

export function nameFromFilename(fileName?: string): string {
  if (!fileName) return '';
  const base = fileName.replace(/\.[^.]+$/, '');
  const cleaned = base
    .replace(/\b(resume|cv|bio|profile|final|updated|v\d+|\d{4})\b/gi, ' ')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length >= 2 && cleaned.length <= 50 && /^[a-zA-Z\s.]+$/.test(cleaned)) {
    return cleaned
      .split(' ')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
      .join(' ');
  }
  return '';
}

/**
 * Parses quick-pasted contacts in any supported style (TSV, CSV, Markdown table,
 * multi-space columns, email lists, multi-line cards, JSON, or freeform lines).
 */
export function parseQuickPasteContacts(raw: string): ExtractedContact[] {
  return analyzeQuickPaste(raw).contacts;
}

/**
 * Extracts contact info from a single person's resume or bio document.
 */
export function extractContactFromDocumentText(
  text: string,
  fileName?: string,
): ExtractedContact {
  const cleanedText = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const emails = cleanedText.match(EMAIL_GLOBAL_RE) ?? [];
  const firstEmail = emails[0];
  const email = firstEmail ? normalizeEmail(firstEmail) : '';

  let guessedName = '';
  const topLines = cleanedText
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .filter((l) => l.length > 0)
    .slice(0, 6);

  for (const line of topLines) {
    if (EMAIL_GLOBAL_RE.test(line)) {
      EMAIL_GLOBAL_RE.lastIndex = 0;
      continue;
    }
    EMAIL_GLOBAL_RE.lastIndex = 0;
    if (/^(resume|curriculum vitae|cv|bio|summary|profile|contact)$/i.test(line)) {
      continue;
    }
    if (/\d{3,}|http|www\.|linkedin|github/i.test(line)) {
      continue;
    }
    const words = line.split(/\s+/);
    if (words.length >= 2 && words.length <= 4 && line.length <= 48 && /^[A-Za-z][A-Za-z.'\- ]+$/.test(line)) {
      guessedName = line;
      break;
    }
  }

  if (!guessedName) {
    guessedName = nameFromFilename(fileName) || (email ? nameFromEmail(email) : '');
  }

  const githubUrl = extractGitHubUrlFromText(cleanedText) || undefined;

  return {
    email,
    name: guessedName,
    bioText: cleanedText,
    githubUrl,
    sourceFileName: fileName,
    customFields: {},
  };
}

/**
 * Smartly decides if a .txt/.md/.docx file contains a list of multiple contacts
 * or a single person's resume/bio.
 */
export function extractContactsSmartFromText(
  text: string,
  fileName?: string,
  mode: 'auto' | 'contact_list' | 'single_resume' = 'auto',
): ExtractedContact[] {
  if (mode === 'single_resume') {
    return [extractContactFromDocumentText(text, fileName)];
  }

  if (mode === 'contact_list') {
    const parsed = parseQuickPasteContacts(text);
    return parsed.map((c) => ({ ...c, sourceFileName: fileName }));
  }

  // Auto mode: check how many unique emails exist in the document
  const matches = text.match(EMAIL_GLOBAL_RE) ?? [];
  const uniqueEmails = new Set(matches.map((m) => normalizeEmail(m)));

  if (uniqueEmails.size >= 2) {
    const parsed = parseQuickPasteContacts(text);
    if (parsed.length >= 2) {
      return parsed.map((c) => ({ ...c, sourceFileName: fileName }));
    }
  }

  return [extractContactFromDocumentText(text, fileName)];
}
