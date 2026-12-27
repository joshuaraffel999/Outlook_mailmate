import type { Recipient, SenderProfile } from './types';

export interface TemplateContext {
  recipient?: Partial<Recipient>;
  sender?: Partial<SenderProfile>;
}

const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_.\- ]+?)(?:\|([^}]*))?\s*\}\}/g;

export const RECIPIENT_VARIABLES = [
  { key: 'name', label: 'Full Name' },
  { key: 'first_name', label: 'First Name' },
  { key: 'email', label: 'Email' },
  { key: 'bio', label: 'Bio / Resume' },
] as const;

export const SENDER_VARIABLES = [
  { key: 'my_name', label: 'My Name' },
  { key: 'my_email', label: 'My Email' },
  { key: 'my_phone', label: 'My Phone' },
  { key: 'my_title', label: 'My Title' },
  { key: 'my_company', label: 'My Company' },
  { key: 'my_signature', label: 'My Signature' },
] as const;

function normalizeKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s\-]+/g, '_');
}

export function extractFirstName(fullName?: string): string {
  const cleaned = (fullName ?? '').trim();
  if (!cleaned) return '';
  return cleaned.split(/\s+/)[0] ?? '';
}

export function buildVariableMap(ctx: TemplateContext): Record<string, string> {
  const map: Record<string, string> = {};

  if (ctx.recipient) {
    const fullName = (ctx.recipient.name ?? '').trim();
    map['name'] = fullName;
    map['full_name'] = fullName;
    map['first_name'] = extractFirstName(fullName);
    map['email'] = (ctx.recipient.email ?? '').trim();
    map['bio'] = (ctx.recipient.bioText ?? '').trim();
    map['resume'] = (ctx.recipient.bioText ?? '').trim();

    if (ctx.recipient.customFields) {
      for (const [k, v] of Object.entries(ctx.recipient.customFields)) {
        const nk = normalizeKey(k);
        if (nk && !(nk in map)) {
          map[nk] = String(v ?? '').trim();
        }
      }
    }
  }

  if (ctx.sender) {
    map['my_name'] = (ctx.sender.name ?? '').trim();
    map['my_email'] = (ctx.sender.email ?? '').trim();
    map['my_phone'] = (ctx.sender.phone ?? '').trim();
    map['my_title'] = (ctx.sender.title ?? '').trim();
    map['my_company'] = (ctx.sender.company ?? '').trim();
    map['my_signature'] = (ctx.sender.signature ?? '').trim();
  }

  return map;
}

export function renderTemplate(template: string, ctx: TemplateContext): string {
  if (!template) return '';
  const vars = buildVariableMap(ctx);
  return template.replace(PLACEHOLDER_REGEX, (_full, rawKey: string, fallback?: string) => {
    const key = normalizeKey(rawKey);
    const val = vars[key];
    if (val && val.length > 0) {
      return val;
    }
    return fallback !== undefined ? fallback : '';
  });
}

export function extractTemplateVariables(template: string): string[] {
  const found = new Set<string>();
  if (!template) return [];
  let m: RegExpExecArray | null;
  const regex = new RegExp(PLACEHOLDER_REGEX.source, 'g');
  while ((m = regex.exec(template)) !== null) {
    found.add(normalizeKey(m[1]));
  }
  return Array.from(found);
}

export function findRecipientSpecificPlaceholders(template: string): string[] {
  const senderKeys = new Set<string>(SENDER_VARIABLES.map((v) => v.key));
  return extractTemplateVariables(template).filter((k) => !senderKeys.has(k));
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function plainTextToHtml(text: string): string {
  if (!text) return '';
  const normalized = text.replace(/\r\n/g, '\n');
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs
    .map((para) => `<div>${escapeHtml(para).replace(/\n/g, '<br>')}</div>`)
    .join('<div><br></div>');
}
