import React, { useRef, useState } from 'react';
import { Eye, Sparkles, AlertTriangle } from 'lucide-react';
import type { DeliveryMode, NormalTemplate, Recipient, SenderProfile } from '../../shared/types';
import {
  RECIPIENT_VARIABLES,
  SENDER_VARIABLES,
  findRecipientSpecificPlaceholders,
  renderTemplate,
} from '../../shared/templateEngine';

interface NormalComposerProps {
  template: NormalTemplate;
  deliveryMode: DeliveryMode;
  recipients: Recipient[];
  senderProfile?: SenderProfile;
  onChange: (next: NormalTemplate) => void;
}

export const NormalComposer: React.FC<NormalComposerProps> = ({
  template,
  deliveryMode,
  recipients,
  senderProfile,
  onChange,
}) => {
  const [previewIdx, setPreviewIdx] = useState(0);
  const [activeField, setActiveField] = useState<'subject' | 'body'>('body');
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const customKeys = Array.from(
    new Set(recipients.flatMap((r) => Object.keys(r.customFields ?? {}))),
  ).slice(0, 12);

  const bulkWarnings =
    deliveryMode === 'bulk'
      ? findRecipientSpecificPlaceholders(`${template.subject} ${template.body}`)
      : [];

  const insertToken = (key: string) => {
    const token = `{{${key}}}`;
    if (activeField === 'subject') {
      const el = subjectRef.current;
      if (el) {
        const start = el.selectionStart ?? template.subject.length;
        const end = el.selectionEnd ?? template.subject.length;
        const next = template.subject.slice(0, start) + token + template.subject.slice(end);
        onChange({ ...template, subject: next });
        setTimeout(() => {
          el.focus();
          el.setSelectionRange(start + token.length, start + token.length);
        }, 0);
      } else {
        onChange({ ...template, subject: template.subject + token });
      }
    } else {
      const el = bodyRef.current;
      if (el) {
        const start = el.selectionStart ?? template.body.length;
        const end = el.selectionEnd ?? template.body.length;
        const next = template.body.slice(0, start) + token + template.body.slice(end);
        onChange({ ...template, body: next });
        setTimeout(() => {
          el.focus();
          el.setSelectionRange(start + token.length, start + token.length);
        }, 0);
      } else {
        onChange({ ...template, body: template.body + token });
      }
    }
  };

  const sampleRecipient: Partial<Recipient> = recipients[previewIdx] ?? {
    name: 'Alex Morgan',
    email: 'alex.morgan@example.com',
    bioText: 'Product Manager with 6 years of experience.',
    customFields: {},
  };

  const previewSubject = renderTemplate(template.subject, {
    recipient: sampleRecipient,
    sender: senderProfile,
  });
  const previewBody = renderTemplate(template.body, {
    recipient: sampleRecipient,
    sender: senderProfile,
  });

  return (
    <div className="space-y-4">
      {bulkWarnings.length > 0 && (
        <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>Bulk Mail Notice:</strong> You used recipient-specific placeholders (
            {bulkWarnings.map((k) => `{{${k}}}`).join(', ')}). In Bulk Mail mode, one email goes to
            multiple people at once, so recipient fields will be blank unless you add fallbacks like{' '}
            <code>{'{{name|there}}'}</code> or switch to Individual mode.
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
            Insert Placeholders (click to insert into {activeField})
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 mr-1">Recipient:</span>
            {RECIPIENT_VARIABLES.map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => insertToken(v.key)}
                className="px-2 py-1 text-xs rounded-md bg-brand-50 text-brand-700 border border-brand-200 hover:bg-brand-100 font-mono"
              >
                {`{{${v.key}}}`}
              </button>
            ))}
            {customKeys.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => insertToken(k.toLowerCase().replace(/[\s\-]+/g, '_'))}
                className="px-2 py-1 text-xs rounded-md bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100 font-mono"
              >
                {`{{${k}}}`}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 mr-1">My Contact Info:</span>
            {SENDER_VARIABLES.map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => insertToken(v.key)}
                className="px-2 py-1 text-xs rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 font-mono"
              >
                {`{{${v.key}}}`}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-slate-500">
            Tip: Use fallback values if a name might be empty, e.g.{' '}
            <code className="bg-slate-100 px-1 rounded">{'Hi {{name|there}},'}</code>
          </p>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Subject *</label>
          <input
            ref={subjectRef}
            type="text"
            onFocus={() => setActiveField('subject')}
            value={template.subject}
            onChange={(e) => onChange({ ...template, subject: e.target.value })}
            placeholder="Quick hello, {{first_name|there}}"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Email Body *</label>
          <textarea
            ref={bodyRef}
            rows={9}
            onFocus={() => setActiveField('body')}
            value={template.body}
            onChange={(e) => onChange({ ...template, body: e.target.value })}
            placeholder={`Hi {{name|there}},\n\nI wanted to reach out regarding...\n\nFeel free to call me at {{my_phone}} or reply to {{my_email}}.\n\n{{my_signature}}`}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-brand-500 outline-none leading-relaxed"
          />
        </div>
      </div>

      {/* Live Preview */}
      <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <Eye className="w-4 h-4 text-brand-600" />
            Live Rendered Preview
          </div>
          {recipients.length > 0 && (
            <select
              value={Math.min(previewIdx, recipients.length - 1)}
              onChange={(e) => setPreviewIdx(Number(e.target.value))}
              className="text-xs border border-slate-300 rounded-md px-2 py-1 bg-white"
            >
              {recipients.slice(0, 50).map((r, idx) => (
                <option key={r.id} value={idx}>
                  {r.name ? `${r.name} <${r.email}>` : r.email}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-2 text-sm">
          <div className="text-xs text-slate-500">
            <strong>To:</strong> {sampleRecipient.email}
          </div>
          <div className="font-semibold text-slate-900 border-b border-slate-100 pb-2">
            {previewSubject || <span className="text-slate-400 italic">(No subject)</span>}
          </div>
          <div className="whitespace-pre-wrap text-slate-700 text-xs leading-relaxed">
            {previewBody || <span className="text-slate-400 italic">(No body)</span>}
          </div>
        </div>

        {(!senderProfile?.phone || !senderProfile?.name) && (
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-brand-500" />
            Configure your per-account name, phone number, and signature in{' '}
            <strong>Settings</strong> so {'{{my_phone}}'} and {'{{my_signature}}'} auto-fill.
          </div>
        )}
      </div>
    </div>
  );
};
