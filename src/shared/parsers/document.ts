import mammoth from 'mammoth';
import * as CFB from 'cfb';

export interface ExtractedDocument {
  fileName: string;
  text: string;
  warning?: string;
}

function getExtensionAssetUrl(path: string): string | undefined {
  const g = globalThis as {
    browser?: { runtime?: { getURL?: (p: string) => string } };
    chrome?: { runtime?: { getURL?: (p: string) => string } };
  };
  return g.browser?.runtime?.getURL?.(path) ?? g.chrome?.runtime?.getURL?.(path);
}

export async function extractTextFromDocx(buffer: ArrayBuffer, fileName: string): Promise<ExtractedDocument> {
  const result = await mammoth.extractRawText({ arrayBuffer: buffer });
  return {
    fileName,
    text: (result.value ?? '').trim(),
  };
}

export async function extractTextFromPdf(buffer: ArrayBuffer, fileName: string): Promise<ExtractedDocument> {
  const pdfjs = await import('pdfjs-dist');
  // Point PDF.js worker to the local bundled worker for Firefox MV3 CSP compliance
  const workerUrl = getExtensionAssetUrl('pdf.worker.min.mjs');
  if (workerUrl) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  }

  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let currentLine = '';
    for (const item of content.items) {
      if ('str' in item) {
        currentLine += item.str;
        if ('hasEOL' in item && item.hasEOL) {
          lines.push(currentLine.trim());
          currentLine = '';
        } else {
          currentLine += ' ';
        }
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
    pages.push(lines.join('\n'));
  }

  return {
    fileName,
    text: pages.join('\n\n').trim(),
  };
}

/**
 * Best-effort client-side text extraction for legacy binary Word .doc (OLE2 97-2003).
 * Extracts readable ASCII & UTF-16LE text runs from the WordDocument stream.
 */
export function extractTextFromLegacyDoc(buffer: ArrayBuffer, fileName: string): ExtractedDocument {
  let bytes = new Uint8Array(buffer);
  try {
    const container = CFB.read(bytes, { type: 'array' });
    const entry = CFB.find(container, 'WordDocument');
    if (entry && entry.content) {
      bytes = new Uint8Array(entry.content as Uint8Array);
    }
  } catch {
    // Fallback to raw bytes if file is actually RTF or plain text renamed to .doc
  }

  // Check if it's actually plain text or RTF saved with .doc extension
  const asciiHeader = new TextDecoder('latin1').decode(bytes.slice(0, 16));
  if (asciiHeader.startsWith('{\\rtf')) {
    const raw = new TextDecoder('latin1').decode(bytes);
    const stripped = raw
      .replace(/\\par[d]?/g, '\n')
      .replace(/\\'[0-9a-fA-F]{2}/g, '')
      .replace(/\\[a-zA-Z]+\d* ?/g, '')
      .replace(/[{}]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return {
      fileName,
      text: stripped,
      warning: 'Parsed RTF-formatted .doc file. Please verify extracted text.',
    };
  }

  // Extract printable ASCII runs (length >= 4) and UTF-16LE printable runs
  const chunks: string[] = [];
  let asciiBuf = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13) {
      asciiBuf += String.fromCharCode(b === 13 ? 10 : b);
    } else {
      if (asciiBuf.trim().length >= 5) {
        chunks.push(asciiBuf.trim());
      }
      asciiBuf = '';
    }
  }
  if (asciiBuf.trim().length >= 5) chunks.push(asciiBuf.trim());

  // Also scan UTF-16LE runs (common in Word 97-2003 Unicode text)
  let u16Buf = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if ((code >= 32 && code <= 126) || code === 10 || code === 13 || (code >= 0x00a0 && code <= 0x024f)) {
      u16Buf += String.fromCharCode(code === 13 ? 10 : code);
    } else {
      if (u16Buf.trim().length >= 6) {
        chunks.push(u16Buf.trim());
      }
      u16Buf = '';
    }
  }
  if (u16Buf.trim().length >= 6) chunks.push(u16Buf.trim());

  // Filter out common binary OLE noise strings
  const noiseRe = /^(Microsoft Word|Normal|Heading \d|Times New Roman|Calibri|Arial|Root Entry|WordDocument|1Table|0Table|SummaryInformation|bjbj)$/i;
  const deduped = Array.from(new Set(chunks)).filter((c) => !noiseRe.test(c) && /[a-zA-Z]{2,}/.test(c));

  return {
    fileName,
    text: deduped.join('\n').trim(),
    warning:
      'Legacy binary .doc extracted using best-effort text scan. For best accuracy, review the text or save as .docx.',
  };
}

export async function extractDocumentText(file: File): Promise<ExtractedDocument> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.markdown')) {
    const text = await file.text();
    return { fileName: file.name, text: text.trim() };
  }
  const buffer = await file.arrayBuffer();
  if (lower.endsWith('.docx')) {
    return extractTextFromDocx(buffer, file.name);
  }
  if (lower.endsWith('.pdf')) {
    return extractTextFromPdf(buffer, file.name);
  }
  if (lower.endsWith('.doc')) {
    return extractTextFromLegacyDoc(buffer, file.name);
  }
  // Default fallback: treat as UTF-8 text
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  return { fileName: file.name, text: text.trim() };
}
