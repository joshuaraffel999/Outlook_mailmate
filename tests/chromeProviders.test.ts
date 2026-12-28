import { describe, expect, it, beforeEach } from 'vitest';
import { detectGmailAccount, sendEmailInGmailTab } from '../src/content/providers/gmail';
import {
  detectZohoAccount,
  findZohoNewMailButton,
  sendEmailInZohoTab,
} from '../src/content/providers/zoho';

function mockVisible(el: HTMLElement): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ width: 120, height: 32, top: 0, left: 0, right: 120, bottom: 32 }),
  });
}

describe('Chrome providers: Gmail and Zoho Mail adapters', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = '';
  });

  it('detects Gmail account and completes compose -> To -> Subject -> Body -> Send', async () => {
    const acctBtn = document.createElement('a');
    acctBtn.setAttribute('aria-label', 'Google Account: Alice Smith\n(alice@gmail.com)');
    document.body.appendChild(acctBtn);

    const detected = detectGmailAccount();
    expect(detected.loggedIn).toBe(true);
    expect(detected.email).toBe('alice@gmail.com');
    expect(detected.displayName).toBe('Alice Smith');
    expect(detected.provider).toBe('gmail');

    let captured: { to: string; subject: string; body: string } | null = null;

    const composeBtn = document.createElement('div');
    composeBtn.setAttribute('role', 'button');
    composeBtn.setAttribute('gh', 'cm');
    composeBtn.textContent = 'Compose';
    mockVisible(composeBtn);

    composeBtn.addEventListener('click', () => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      mockVisible(dialog);

      const toInput = document.createElement('input');
      toInput.setAttribute('aria-label', 'To recipients');
      mockVisible(toInput);

      const subject = document.createElement('input');
      subject.name = 'subjectbox';
      mockVisible(subject);

      const body = document.createElement('div');
      body.setAttribute('role', 'textbox');
      body.setAttribute('aria-label', 'Message Body');
      body.setAttribute('contenteditable', 'true');
      mockVisible(body);

      const sendBtn = document.createElement('div');
      sendBtn.setAttribute('role', 'button');
      sendBtn.setAttribute('aria-label', 'Send ‪(Ctrl-Enter)‬');
      sendBtn.textContent = 'Send';
      mockVisible(sendBtn);

      sendBtn.addEventListener('click', () => {
        captured = {
          to: toInput.value,
          subject: subject.value,
          body: body.textContent ?? '',
        };
        dialog.remove();
      });

      dialog.appendChild(toInput);
      dialog.appendChild(subject);
      dialog.appendChild(body);
      dialog.appendChild(sendBtn);
      document.body.appendChild(dialog);
    });

    document.body.appendChild(composeBtn);

    const res = await sendEmailInGmailTab({
      expectedEmail: 'alice@gmail.com',
      to: ['bob@company.com'],
      subject: 'Hello from Chrome Gmail',
      bodyHtml: '<div>Hi Bob!</div>',
      bodyText: 'Hi Bob!',
      dryRunMode: 'off',
    });

    expect(res).toEqual({ ok: true, mode: 'off' });
    expect(captured).toEqual({
      to: 'bob@company.com',
      subject: 'Hello from Chrome Gmail',
      body: 'Hi Bob!',
    });
  });

  it('detects Zoho Mail account and completes New Mail -> To -> Subject -> Body -> Send', async () => {
    const profile = document.createElement('button');
    profile.setAttribute('data-testid', 'profile-btn');
    profile.setAttribute('aria-label', 'Account: sales@zohocorp.com');
    document.body.appendChild(profile);

    const detected = detectZohoAccount();
    expect(detected.loggedIn).toBe(true);
    expect(detected.email).toBe('sales@zohocorp.com');
    expect(detected.provider).toBe('zoho');

    let captured: { to: string; subject: string; body: string } | null = null;

    const newMail = document.createElement('button');
    newMail.setAttribute('data-action', 'compose');
    newMail.textContent = 'New Mail';
    mockVisible(newMail);

    newMail.addEventListener('click', () => {
      const compose = document.createElement('div');
      compose.className = 'zmCompose';

      const toInput = document.createElement('input');
      toInput.setAttribute('aria-label', 'To');
      mockVisible(toInput);

      const subject = document.createElement('input');
      subject.setAttribute('placeholder', 'Subject');
      mockVisible(subject);

      const body = document.createElement('div');
      body.className = 'ze_area';
      body.setAttribute('contenteditable', 'true');
      mockVisible(body);

      const sendBtn = document.createElement('button');
      sendBtn.setAttribute('aria-label', 'Send');
      sendBtn.textContent = 'Send';
      mockVisible(sendBtn);

      sendBtn.addEventListener('click', () => {
        captured = {
          to: toInput.value,
          subject: subject.value,
          body: body.textContent ?? '',
        };
        compose.remove();
      });

      compose.appendChild(toInput);
      compose.appendChild(subject);
      compose.appendChild(body);
      compose.appendChild(sendBtn);
      document.body.appendChild(compose);
    });

    document.body.appendChild(newMail);

    const res = await sendEmailInZohoTab({
      expectedEmail: 'sales@zohocorp.com',
      to: ['lead@startup.io'],
      subject: 'Hello from Chrome Zoho',
      bodyHtml: '<div>Hi there!</div>',
      bodyText: 'Hi there!',
      dryRunMode: 'off',
    });

    expect(res).toEqual({ ok: true, mode: 'off' });
    expect(captured).toEqual({
      to: 'lead@startup.io',
      subject: 'Hello from Chrome Zoho',
      body: 'Hi there!',
    });
  });

  it('aborts safely when logged-in Gmail address mismatches expectedEmail', async () => {
    const acctBtn = document.createElement('a');
    acctBtn.setAttribute('aria-label', 'Google Account: Other (other@gmail.com)');
    document.body.appendChild(acctBtn);

    const res = await sendEmailInGmailTab({
      expectedEmail: 'alice@gmail.com',
      to: ['bob@company.com'],
      subject: 'Test',
      bodyHtml: '<div>Hi</div>',
      bodyText: 'Hi',
      dryRunMode: 'off',
    });

    expect(res.ok).toBe(false);
    expect(res.code).toBe('ACCOUNT_MISMATCH');
  });

  it('finds Zoho Workplace non-button SplitButton New Mail span and ignores mailer-daemon in Inbox list', () => {
    // Inbox list containing mailer-daemon tooltip (must NOT be treated as user's own email!)
    const list = document.createElement('div');
    list.className = 'zmList';
    const row = document.createElement('div');
    row.setAttribute('title', 'mailer-daemon@mail.zoho.com');
    row.textContent = 'mailer-daemon@mail.zoho.com';
    list.appendChild(row);
    document.body.appendChild(list);

    // Header containing user's actual email
    const header = document.createElement('header');
    const avatar = document.createElement('div');
    avatar.setAttribute('title', 'owner@mydomain.com');
    header.appendChild(avatar);
    document.body.appendChild(header);

    const detected = detectZohoAccount();
    expect(detected.loggedIn).toBe(true);
    expect(detected.email).toBe('owner@mydomain.com');

    // Zoho SplitButton: chevron + non-button <span>New Mail</span>
    const chevron = document.createElement('button');
    chevron.setAttribute('aria-label', 'New Mail dropdown');
    chevron.setAttribute('aria-haspopup', 'menu');
    mockVisible(chevron);

    const newMailSpan = document.createElement('span');
    newMailSpan.textContent = 'New Mail';
    mockVisible(newMailSpan);

    document.body.appendChild(chevron);
    document.body.appendChild(newMailSpan);

    expect(findZohoNewMailButton()).toBe(newMailSpan);
  });

  it('handles Gmail compose where <form method="POST"> wraps only header and PeopleKit To combobox mounts asynchronously', async () => {
    const acctBtn = document.createElement('a');
    acctBtn.setAttribute('aria-label', 'Google Account: Albert (albert@gmail.com)');
    document.body.appendChild(acctBtn);

    let sentData: { to: string; subject: string; body: string } | null = null;

    const composeBtn = document.createElement('div');
    composeBtn.setAttribute('role', 'button');
    composeBtn.setAttribute('gh', 'cm');
    composeBtn.textContent = 'Compose';
    mockVisible(composeBtn);

    composeBtn.addEventListener('click', () => {
      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      mockVisible(dialog);

      // Exact real Gmail structure: <form method="POST"> ONLY wraps To + Subject, NOT Body or Send!
      const headerForm = document.createElement('form');
      headerForm.method = 'POST';
      mockVisible(headerForm);

      const toRow = document.createElement('div');
      const toLabel = document.createElement('span');
      toLabel.textContent = 'To';
      mockVisible(toLabel);
      toRow.appendChild(toLabel);

      const subject = document.createElement('input');
      subject.name = 'subjectbox';
      mockVisible(subject);

      headerForm.appendChild(toRow);
      headerForm.appendChild(subject);

      // PeopleKit mounts To combobox asynchronously 120ms after subjectbox appears
      let toInput: HTMLInputElement | null = null;
      setTimeout(() => {
        toInput = document.createElement('input');
        toInput.setAttribute('role', 'combobox');
        mockVisible(toInput);
        toRow.appendChild(toInput);
      }, 120);

      // Body & Send are SIBLINGS of <form>, inside div[role="dialog"]
      const body = document.createElement('div');
      body.setAttribute('role', 'textbox');
      body.setAttribute('aria-label', 'Message Body');
      body.setAttribute('contenteditable', 'true');
      mockVisible(body);

      const sendBtn = document.createElement('div');
      sendBtn.setAttribute('role', 'button');
      sendBtn.setAttribute('aria-label', 'Send');
      mockVisible(sendBtn);
      sendBtn.addEventListener('click', () => {
        sentData = {
          to: toInput?.value ?? '',
          subject: subject.value,
          body: body.textContent ?? '',
        };
        dialog.remove();
      });

      dialog.appendChild(headerForm);
      dialog.appendChild(body);
      dialog.appendChild(sendBtn);
      document.body.appendChild(dialog);
    });

    document.body.appendChild(composeBtn);

    const res = await sendEmailInGmailTab({
      expectedEmail: 'albert@gmail.com',
      to: ['js2629@njit.edu'],
      subject: 'Hello Janish',
      bodyHtml: '<div>Hi Janish!</div>',
      bodyText: 'Hi Janish!',
      dryRunMode: 'off',
    });

    expect(res).toEqual({ ok: true, mode: 'off' });
    expect(sentData).toEqual({
      to: 'js2629@njit.edu',
      subject: 'Hello Janish',
      body: 'Hi Janish!',
    });
  });

  it('ignores synthetic tab-<id>@workplace.zoho.com placeholder expectedEmail instead of failing safety check', async () => {
    const header = document.createElement('header');
    const avatar = document.createElement('div');
    avatar.setAttribute('title', 'ren@trainerbridge.org');
    header.appendChild(avatar);
    document.body.appendChild(header);

    const newMail = document.createElement('button');
    newMail.setAttribute('data-action', 'compose');
    newMail.textContent = 'New Mail';
    mockVisible(newMail);
    newMail.addEventListener('click', () => {
      const compose = document.createElement('div');
      compose.className = 'zmCompose';
      const toInput = document.createElement('input');
      toInput.setAttribute('aria-label', 'To');
      mockVisible(toInput);
      const subject = document.createElement('input');
      subject.setAttribute('placeholder', 'Subject');
      mockVisible(subject);
      const body = document.createElement('div');
      body.className = 'ze_area';
      body.setAttribute('contenteditable', 'true');
      mockVisible(body);
      const sendBtn = document.createElement('button');
      sendBtn.setAttribute('aria-label', 'Send');
      mockVisible(sendBtn);
      sendBtn.addEventListener('click', () => compose.remove());
      compose.append(toInput, subject, body, sendBtn);
      document.body.appendChild(compose);
    });
    document.body.appendChild(newMail);

    const res = await sendEmailInZohoTab({
      expectedEmail: 'tab-2131853018@workplace.zoho.com',
      to: ['recipient@example.com'],
      subject: 'Safety Check Test',
      bodyHtml: '<div>Hello</div>',
      bodyText: 'Hello',
      dryRunMode: 'off',
    });

    expect(res).toEqual({ ok: true, mode: 'off' });

    const res2 = await sendEmailInZohoTab({
      expectedEmail: 'zoho-account@zoho.com',
      to: ['recipient2@example.com'],
      subject: 'Deterministic Fallback Safety Check',
      bodyHtml: '<div>Hello 2</div>',
      bodyText: 'Hello 2',
      dryRunMode: 'off',
    });

    expect(res2).toEqual({ ok: true, mode: 'off' });
  });

  it('detects Zoho email from plain-string and JSON localStorage values', () => {
    const data = new Map<string, string>([['zm_user_email', 'ren@trainerbridge.org']]);
    const stubStorage: Storage = {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (k: string) => data.get(k) ?? null,
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      removeItem: (k: string) => {
        data.delete(k);
      },
      setItem: (k: string, v: string) => {
        data.set(k, v);
      },
    };
    const prev = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, value: stubStorage });
    try {
      const detected = detectZohoAccount();
      expect(detected.loggedIn).toBe(true);
      expect(detected.email).toBe('ren@trainerbridge.org');
    } finally {
      if (prev) Object.defineProperty(window, 'localStorage', prev);
      else delete (window as unknown as Record<string, unknown>).localStorage;
    }
  });
});
