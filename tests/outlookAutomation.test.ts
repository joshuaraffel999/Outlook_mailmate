import { describe, expect, it, beforeEach } from 'vitest';
import { OutlookSelectors } from '../src/content/outlookSelectors';
import { abortActiveOutlookSend, sendEmailInOutlookTab } from '../src/content/outlookAutomation';

function mockVisible(el: HTMLElement): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ width: 120, height: 32, top: 0, left: 0, right: 120, bottom: 32 }),
  });
}

describe('outlookSelectors and outlookAutomation', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('switches from Message ribbon tab to Home tab to find Fluent UI SplitButton New mail and ignores dropdown chevron', async () => {
    // Account shell
    const me = document.createElement('button');
    me.id = 'O365_MainLink_Me';
    me.setAttribute('aria-label', 'Account manager for Best Luck (bestluck.bl@outlook.com)');
    document.body.appendChild(me);

    // Ribbon tabs: Home (inactive) & Message (currently active, so New mail is NOT mounted yet)
    const homeTab = document.createElement('button');
    homeTab.setAttribute('role', 'tab');
    homeTab.textContent = 'Home';
    mockVisible(homeTab);
    document.body.appendChild(homeTab);

    let sentPayload: { to: string; subject: string; body: string } | null = null;

    homeTab.addEventListener('click', () => {
      if (document.querySelector('.fui-SplitButton')) return;
      const split = document.createElement('div');
      split.className = 'fui-SplitButton';

      // Dropdown chevron first in DOM (must be ignored!)
      const chevron = document.createElement('button');
      chevron.setAttribute('aria-label', 'New mail dropdown');
      chevron.setAttribute('aria-haspopup', 'menu');
      mockVisible(chevron);

      // Actual New mail button with inner span
      const newMail = document.createElement('button');
      const span = document.createElement('span');
      span.textContent = 'New mail';
      newMail.appendChild(span);
      mockVisible(newMail);

      newMail.addEventListener('click', () => {
        // Mount compose pane where "To" has NO aria-label on contenteditable, only a sibling "To" button
        const compose = document.createElement('div');
        compose.id = 'compose-pane';

        const toRow = document.createElement('div');
        const toLabelBtn = document.createElement('button');
        toLabelBtn.textContent = 'To';
        mockVisible(toLabelBtn);
        const toEditor = document.createElement('div');
        toEditor.setAttribute('contenteditable', 'true');
        toEditor.setAttribute('role', 'textbox');
        toEditor.className = 'EditorClass';
        mockVisible(toEditor);

        // Simulate Outlook PeoplePicker converting Enter into a resolved pill
        toEditor.addEventListener('keydown', (ev) => {
          if ((ev as KeyboardEvent).key === 'Enter' && toEditor.textContent?.trim()) {
            const pill = document.createElement('span');
            pill.setAttribute('aria-label', toEditor.textContent.trim());
            pill.textContent = toEditor.textContent.trim();
            toRow.insertBefore(pill, toEditor);
            toEditor.textContent = '';
          }
        });

        toRow.appendChild(toLabelBtn);
        toRow.appendChild(toEditor);

        const subject = document.createElement('input');
        subject.setAttribute('placeholder', 'Add a subject');
        mockVisible(subject);

        const body = document.createElement('div');
        body.setAttribute('role', 'textbox');
        body.setAttribute('aria-label', 'Message body');
        body.setAttribute('contenteditable', 'true');
        mockVisible(body);

        const scheduleChevron = document.createElement('button');
        scheduleChevron.setAttribute('aria-label', 'Schedule send');
        mockVisible(scheduleChevron);

        const sendBtn = document.createElement('button');
        sendBtn.setAttribute('aria-label', 'Send');
        mockVisible(sendBtn);
        sendBtn.addEventListener('click', () => {
          const pillText = toRow.querySelector('span')?.textContent ?? '';
          sentPayload = {
            to: pillText,
            subject: subject.value,
            body: body.textContent ?? '',
          };
          compose.remove();
        });

        compose.appendChild(toRow);
        compose.appendChild(subject);
        compose.appendChild(body);
        compose.appendChild(scheduleChevron);
        compose.appendChild(sendBtn);
        document.body.appendChild(compose);
      });

      split.appendChild(chevron);
      split.appendChild(newMail);
      document.body.appendChild(split);
    });

    // Initially New mail isn't mounted because Home tab wasn't active
    expect(OutlookSelectors.findNewMailButton()).toBeNull();

    const res = await sendEmailInOutlookTab({
      expectedEmail: 'bestluck.bl@outlook.com',
      to: ['olivia@example.com'],
      subject: 'Hello Olivia',
      bodyHtml: '<div>Hi Olivia!</div>',
      bodyText: 'Hi Olivia!',
      dryRunMode: 'off',
    });

    expect(res).toEqual({ ok: true, mode: 'off' });
    expect(sentPayload).toEqual({
      to: 'olivia@example.com',
      subject: 'Hello Olivia',
      body: 'Hi Olivia!',
    });
  });

  it('ignores Schedule send chevron when finding Send button', () => {
    const schedule = document.createElement('button');
    schedule.setAttribute('aria-label', 'Schedule send');
    mockVisible(schedule);

    const send = document.createElement('button');
    send.setAttribute('aria-label', 'Send');
    mockVisible(send);

    document.body.appendChild(schedule);
    document.body.appendChild(send);

    expect(OutlookSelectors.findSendButton()).toBe(send);
  });

  it('immediately aborts an in-flight send when abortActiveOutlookSend() is called', async () => {
    const me = document.createElement('button');
    me.id = 'O365_MainLink_Me';
    me.setAttribute('aria-label', 'Account manager for User (user@outlook.com)');
    document.body.appendChild(me);

    const start = Date.now();
    const promise = sendEmailInOutlookTab({
      expectedEmail: 'user@outlook.com',
      to: ['test@example.com'],
      subject: 'Hi',
      bodyHtml: '<div>Hi</div>',
      bodyText: 'Hi',
      dryRunMode: 'off',
    });

    setTimeout(() => abortActiveOutlookSend(), 30);
    const res = await promise;
    const elapsed = Date.now() - start;

    expect(res.ok).toBe(false);
    expect(elapsed).toBeLessThan(1000);
  });
});
