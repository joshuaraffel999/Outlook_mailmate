import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  MailMateDatabase,
  defaultSenderProfile,
  duplicateCampaign,
  exportRecipientsToCsv,
  getAccountDailyCount,
  getLocalDateString,
  incrementAccountDailyCount,
  makeAccountKey,
} from '../src/shared/db';
import type { Campaign, Recipient } from '../src/shared/types';

describe('multi-account IndexedDB isolation', () => {
  it('isolates daily counters and campaigns across separate Firefox containers & Outlook accounts', async () => {
    const testDb = new MailMateDatabase(`test_db_${Date.now()}`);
    const today = getLocalDateString();

    const keyA = makeAccountKey('firefox-container-1', 'sales@company.com');
    const keyB = makeAccountKey('firefox-container-2', 'personal@outlook.com');

    expect(keyA).not.toBe(keyB);

    await testDb.accounts.bulkAdd([
      {
        accountKey: keyA,
        email: 'sales@company.com',
        displayName: 'Sales',
        cookieStoreId: 'firefox-container-1',
        containerName: 'Work',
        containerColor: 'blue',
        origin: 'https://outlook.office.com',
        status: 'online',
        senderProfile: defaultSenderProfile('sales@company.com', 'Sales'),
        dailySentCount: 0,
        dailyCountDate: today,
        updatedAt: Date.now(),
      },
      {
        accountKey: keyB,
        email: 'personal@outlook.com',
        displayName: 'Personal',
        cookieStoreId: 'firefox-container-2',
        containerName: 'Personal',
        containerColor: 'orange',
        origin: 'https://outlook.live.com',
        status: 'online',
        senderProfile: defaultSenderProfile('personal@outlook.com', 'Personal'),
        dailySentCount: 0,
        dailyCountDate: today,
        updatedAt: Date.now(),
      },
    ]);

    await incrementAccountDailyCount(keyA, 5, testDb);
    await incrementAccountDailyCount(keyB, 1, testDb);

    expect(await getAccountDailyCount(keyA, testDb)).toBe(5);
    expect(await getAccountDailyCount(keyB, testDb)).toBe(1);

    const cmpA: Campaign = {
      id: 'cmp_a',
      accountKey: keyA,
      name: 'Q4 Outreach',
      status: 'completed',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      deliveryMode: 'individual',
      bulkConfig: { field: 'bcc', batchSize: 25 },
      composeMode: 'normal',
      normalTemplate: { subject: 'Hi', body: 'Hello' },
      tailorConfig: {
        masterSubject: '',
        masterBody: '',
        instructions: '',
        executionMode: 'review_first',
      },
      scheduleConfig: {
        preset: 'safe',
        mainIntervalSec: 90,
        randomEnabled: true,
        jitterPercent: 30,
        dryRunMode: 'off',
      },
      stats: { total: 1, pending: 0, sent: 1, failed: 0, skipped: 0 },
    };

    const recA: Recipient = {
      id: 'rcp_1',
      campaignId: 'cmp_a',
      email: 'lead@client.com',
      name: 'Lead One',
      bioText: 'Founder',
      customFields: {},
      tailorStatus: 'none',
      sendStatus: 'sent',
      sentAt: Date.now(),
      attempts: 1,
      orderIndex: 0,
    };

    await testDb.campaigns.add(cmpA);
    await testDb.recipients.add(recA);

    // Clone campaign A onto Account B cleanly with reset recipient statuses
    const cloned = await duplicateCampaign('cmp_a', keyB, testDb);
    expect(cloned).toBeDefined();
    expect(cloned?.accountKey).toBe(keyB);
    expect(cloned?.status).toBe('draft');

    const clonedRecs = await testDb.recipients.where('campaignId').equals(cloned!.id).toArray();
    expect(clonedRecs).toHaveLength(1);
    expect(clonedRecs[0].sendStatus).toBe('pending');

    const csv = exportRecipientsToCsv([recA]);
    expect(csv).toContain('lead@client.com');
    expect(csv).toContain('sent');

    await testDb.delete();
  });
});
