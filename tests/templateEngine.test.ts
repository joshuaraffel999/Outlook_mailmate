import { describe, expect, it } from 'vitest';
import {
  findRecipientSpecificPlaceholders,
  plainTextToHtml,
  renderTemplate,
} from '../src/shared/templateEngine';

describe('templateEngine', () => {
  it('renders recipient, custom, and sender variables', () => {
    const out = renderTemplate(
      'Hi {{first_name}} ({{name}}) at {{company}}, reach me at {{my_phone}} or {{my_email}}.\n{{my_signature}}',
      {
        recipient: {
          name: 'Jane Doe',
          email: 'jane@acme.com',
          customFields: { Company: 'Acme Corp' },
        },
        sender: {
          name: 'Alex Sender',
          email: 'alex@work.com',
          phone: '+1-555-0199',
          signature: 'Best,\nAlex',
        },
      },
    );

    expect(out).toBe(
      'Hi Jane (Jane Doe) at Acme Corp, reach me at +1-555-0199 or alex@work.com.\nBest,\nAlex',
    );
  });

  it('uses fallback values when recipient fields are empty', () => {
    const out = renderTemplate('Hi {{name|there}}, welcome to {{company|our network}}!', {
      recipient: { name: '', email: 'anon@example.com', customFields: {} },
    });
    expect(out).toBe('Hi there, welcome to our network!');
  });

  it('identifies recipient-specific placeholders for bulk mode warnings', () => {
    const vars = findRecipientSpecificPlaceholders(
      'Hi {{name}}, call {{my_phone}} or email {{my_email}} regarding {{role}}.',
    );
    expect(vars).toEqual(['name', 'role']);
  });

  it('escapes HTML safely when converting plain text to email HTML', () => {
    const html = plainTextToHtml('Hello <world>\nLine 2\n\nPara 2');
    expect(html).toContain('Hello &lt;world&gt;<br>Line 2');
    expect(html).toContain('<div>Para 2</div>');
  });
});
