import Dexie, { type Table } from 'dexie';
import type {
  ActivityLog,
  Campaign,
  CampaignStats,
  OutlookAccount,
  Recipient,
  SenderProfile,
} from './types';

export class MailMateDatabase extends Dexie {
  accounts!: Table<OutlookAccount, string>;
  campaigns!: Table<Campaign, string>;
  recipients!: Table<Recipient, string>;
  activityLogs!: Table<ActivityLog, number>;

  constructor(name = 'MailMateForOutlookDB') {
    super(name);
    this.version(1).stores({
      accounts: 'accountKey, email, cookieStoreId, status, updatedAt',
      campaigns: 'id, accountKey, status, updatedAt, createdAt',
      recipients: 'id, campaignId, [campaignId+sendStatus], [campaignId+orderIndex], email',
      activityLogs: '++id, campaignId, accountKey, timestamp',
    });
  }
}

export const db = new MailMateDatabase();

export function createId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getLocalDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function makeAccountKey(cookieStoreId: string, email: string): string {
  return `${cookieStoreId || 'firefox-default'}::${email.trim().toLowerCase()}`;
}

export function defaultSenderProfile(email = '', displayName = ''): SenderProfile {
  return {
    name: displayName,
    email,
    phone: '',
    title: '',
    company: '',
    signature: displayName ? `Best regards,\n${displayName}` : 'Best regards,',
  };
}

export async function recomputeCampaignStats(
  campaignId: string,
  database: MailMateDatabase = db,
): Promise<CampaignStats> {
  const rows = await database.recipients.where('campaignId').equals(campaignId).toArray();
  const stats: CampaignStats = {
    total: rows.length,
    pending: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  };
  for (const r of rows) {
    if (r.sendStatus === 'sent') stats.sent++;
    else if (r.sendStatus === 'failed') stats.failed++;
    else if (r.sendStatus === 'skipped') stats.skipped++;
    else stats.pending++;
  }
  await database.campaigns.update(campaignId, {
    stats,
    updatedAt: Date.now(),
  });
  return stats;
}

export async function logActivity(
  entry: Omit<ActivityLog, 'id' | 'timestamp'>,
  database: MailMateDatabase = db,
): Promise<void> {
  await database.activityLogs.add({
    ...entry,
    timestamp: Date.now(),
  });
}

export async function incrementAccountDailyCount(
  accountKey: string,
  delta = 1,
  database: MailMateDatabase = db,
): Promise<number> {
  const today = getLocalDateString();
  const account = await database.accounts.get(accountKey);
  if (!account) return 0;
  const nextCount = account.dailyCountDate === today ? account.dailySentCount + delta : delta;
  await database.accounts.update(accountKey, {
    dailySentCount: nextCount,
    dailyCountDate: today,
    updatedAt: Date.now(),
  });
  return nextCount;
}

export async function getAccountDailyCount(
  accountKey: string,
  database: MailMateDatabase = db,
): Promise<number> {
  const today = getLocalDateString();
  const account = await database.accounts.get(accountKey);
  if (!account) return 0;
  return account.dailyCountDate === today ? account.dailySentCount : 0;
}

export async function deleteCampaignCascade(
  campaignId: string,
  database: MailMateDatabase = db,
): Promise<void> {
  await database.transaction('rw', database.campaigns, database.recipients, database.activityLogs, async () => {
    await database.recipients.where('campaignId').equals(campaignId).delete();
    await database.activityLogs.where('campaignId').equals(campaignId).delete();
    await database.campaigns.delete(campaignId);
  });
}

export async function duplicateCampaign(
  sourceCampaignId: string,
  targetAccountKey?: string,
  database: MailMateDatabase = db,
): Promise<Campaign | undefined> {
  const source = await database.campaigns.get(sourceCampaignId);
  if (!source) return undefined;
  const sourceRecipients = await database.recipients
    .where('campaignId')
    .equals(sourceCampaignId)
    .sortBy('orderIndex');

  const now = Date.now();
  const newId = createId('cmp');
  const cloned: Campaign = {
    ...source,
    id: newId,
    accountKey: targetAccountKey || source.accountKey,
    name: `${source.name} (Copy)`,
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    nextSendAt: undefined,
    lastError: undefined,
    stats: {
      total: sourceRecipients.length,
      pending: sourceRecipients.length,
      sent: 0,
      failed: 0,
      skipped: 0,
    },
  };

  const clonedRecipients: Recipient[] = sourceRecipients.map((r, idx) => ({
    ...r,
    id: createId('rcp'),
    campaignId: newId,
    sendStatus: 'pending',
    sentAt: undefined,
    errorMessage: undefined,
    attempts: 0,
    orderIndex: idx,
  }));

  await database.transaction('rw', database.campaigns, database.recipients, async () => {
    await database.campaigns.add(cloned);
    if (clonedRecipients.length > 0) {
      await database.recipients.bulkAdd(clonedRecipients);
    }
  });

  return cloned;
}

export function exportRecipientsToCsv(recipients: Recipient[]): string {
  const headers = [
    'Email',
    'Name',
    'Send Status',
    'Tailor Status',
    'Attempts',
    'Sent At',
    'Error',
    'Subject Used',
  ];

  const escapeCsv = (val: unknown): string => {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const lines = [headers.map(escapeCsv).join(',')];
  for (const r of recipients) {
    lines.push(
      [
        r.email,
        r.name,
        r.sendStatus,
        r.tailorStatus,
        r.attempts,
        r.sentAt ? new Date(r.sentAt).toISOString() : '',
        r.errorMessage ?? '',
        r.tailoredSubject ?? '',
      ]
        .map(escapeCsv)
        .join(','),
    );
  }
  return lines.join('\r\n');
}
