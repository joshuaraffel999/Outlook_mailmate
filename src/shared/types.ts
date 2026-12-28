export type MailProvider = 'outlook' | 'gmail' | 'zoho';

export type AccountStatus = 'online' | 'tab_closed' | 'needs_login';

export type CampaignStatus = 'draft' | 'running' | 'paused' | 'completed' | 'stopped';

export type DeliveryMode = 'individual' | 'bulk';

export type BulkField = 'bcc' | 'to' | 'cc';

export type ComposeMode = 'normal' | 'tailor';

export type TailorExecutionMode = 'review_first' | 'on_the_fly';

export type DryRunMode = 'off' | 'save_draft' | 'simulate';

export type IntervalPresetId = 'safe' | 'balanced' | 'fast' | 'custom';

export type TailorStatus = 'none' | 'generating' | 'ready' | 'error';

export type GitHubStatus = 'none' | 'fetching' | 'ready' | 'error';

export type SendStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'skipped';

export interface GitHubRepoSummary {
  name: string;
  fullName: string;
  url: string;
  description: string;
  language: string;
  topics: string[];
  stars: number;
  updatedAt: string;
  isFork: boolean;
  readmeExcerpt?: string;
  /** Whether AI tailoring should include this repository (default true) */
  selected: boolean;
}

export interface GitHubEnrichment {
  username: string;
  profileUrl: string;
  targetType: 'profile' | 'repo';
  name: string;
  bio: string;
  company: string;
  location: string;
  publicRepos: number;
  followers: number;
  repos: GitHubRepoSummary[];
  fetchedAt: number;
}

export interface GitHubInspectOptions {
  enabled: boolean;
  maxRepos: number;
  includeReadme: boolean;
  skipForks: boolean;
}

export interface GitHubRateLimitInfo {
  remaining: number;
  limit: number;
  resetAt: number;
}

export interface SenderProfile {
  name: string;
  email: string;
  phone: string;
  title: string;
  company: string;
  signature: string;
}

export interface OutlookAccount {
  /** Deterministic unique key: `${cookieStoreId}::${email.toLowerCase()}` */
  accountKey: string;
  provider?: MailProvider;
  email: string;
  displayName: string;
  cookieStoreId: string;
  containerName: string;
  containerColor: string;
  origin: string;
  lastTabId?: number;
  status: AccountStatus;
  senderProfile: SenderProfile;
  dailySentCount: number;
  /** YYYY-MM-DD in local time */
  dailyCountDate: string;
  updatedAt: number;
}

export interface BulkConfig {
  field: BulkField;
  batchSize: number;
}

export interface NormalTemplate {
  subject: string;
  body: string;
}

export interface SavedTailorPrompt {
  id: string;
  name: string;
  prompt: string;
}

export interface TailorConfig {
  masterSubject: string;
  masterBody: string;
  instructions: string;
  /** High-priority custom prompt given to the AI model before tailoring */
  additionalPrompt?: string;
  /** When true, run AI tailoring even if a recipient has no bio/resume */
  tailorWithoutBio?: boolean;
  /** GitHub repository inspection configuration for AI Tailor Mode */
  githubOptions?: GitHubInspectOptions;
  modelOverride?: string;
  executionMode: TailorExecutionMode;
}

export interface ScheduleConfig {
  preset: IntervalPresetId;
  /** Main interval in seconds */
  mainIntervalSec: number;
  randomEnabled: boolean;
  /** Percentage jitter around mainIntervalSec (e.g., 30 => ±30%) */
  jitterPercent: number;
  /** Optional daily send limit per account (0 or undefined = unlimited) */
  dailyLimit?: number;
  dryRunMode: DryRunMode;
}

export interface CampaignStats {
  total: number;
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface Campaign {
  id: string;
  /** Primary Outlook accountKey (backward compatible) */
  accountKey: string;
  /** Optional multi-account sender pool (when length > 1, distributes recipients round-robin concurrently) */
  accountKeys?: string[];
  name: string;
  status: CampaignStatus;
  createdAt: number;
  updatedAt: number;
  deliveryMode: DeliveryMode;
  bulkConfig: BulkConfig;
  composeMode: ComposeMode;
  normalTemplate: NormalTemplate;
  tailorConfig: TailorConfig;
  scheduleConfig: ScheduleConfig;
  nextSendAt?: number;
  lastError?: string;
  stats: CampaignStats;
}

export interface Recipient {
  id: string;
  campaignId: string;
  email: string;
  name: string;
  bioText: string;
  sourceFileName?: string;
  /** Optional GitHub profile or repository URL for AI inspection */
  githubUrl?: string;
  githubStatus?: GitHubStatus;
  githubError?: string;
  githubData?: GitHubEnrichment;
  customFields: Record<string, string>;
  /** Optional one-off prompt override for tailoring this specific recipient */
  customPrompt?: string;
  tailoredSubject?: string;
  tailoredBody?: string;
  tailorStatus: TailorStatus;
  tailorError?: string;
  sendStatus: SendStatus;
  sentAt?: number;
  errorMessage?: string;
  attempts: number;
  orderIndex: number;
}

export interface ActivityLog {
  id?: number;
  campaignId: string;
  accountKey: string;
  recipientId?: string;
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  temperature: number;
  maxConcurrency: number;
}

export interface AppBehaviorConfig {
  notificationsEnabled: boolean;
  /** Max concurrent Outlook accounts sending simultaneously (default 10) */
  maxConcurrentAccounts?: number;
}

export interface GitHubSettings {
  personalAccessToken: string;
}

export interface AppSettings {
  ai: AIConfig;
  github?: GitHubSettings;
  behavior: AppBehaviorConfig;
  defaultSchedule: ScheduleConfig;
  savedTailorPrompts?: SavedTailorPrompt[];
}

export interface LiveRunnerSnapshot {
  accountKey: string;
  campaignId: string;
  campaignName: string;
  status: CampaignStatus;
  currentRecipientEmail?: string;
  currentPhase?: 'idle' | 'verifying' | 'tailoring' | 'sending' | 'waiting';
  nextSendAt?: number;
  lastDelaySec?: number;
  sent: number;
  failed: number;
  pending: number;
  total: number;
}

export interface XPIKIModelInfo {
  id: string;
  owned_by?: string;
}

export interface SendEmailPayload {
  expectedEmail: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  dryRunMode: DryRunMode;
}

export interface ContentAccountInfo {
  loggedIn: boolean;
  email?: string;
  displayName?: string;
  origin: string;
  provider?: MailProvider;
}

export interface ContentSendResult {
  ok: boolean;
  mode: DryRunMode;
  error?: string;
  code?:
    | 'ACCOUNT_MISMATCH'
    | 'NOT_LOGGED_IN'
    | 'RATE_LIMITED'
    | 'UI_NOT_READY'
    | 'COMPOSE_FAILED'
    | 'SEND_FAILED';
}

export type RuntimeRequest =
  | { type: 'DISCOVER_ACCOUNTS' }
  | { type: 'CREATE_OUTLOOK_CONTAINER'; name?: string; origin?: string }
  | { type: 'GET_LIVE_STATUS' }
  | { type: 'START_CAMPAIGN'; campaignId: string }
  | { type: 'PAUSE_CAMPAIGN'; campaignId: string }
  | { type: 'PAUSE_ALL_CAMPAIGNS' }
  | { type: 'RESUME_CAMPAIGN'; campaignId: string }
  | { type: 'STOP_CAMPAIGN'; campaignId: string }
  | { type: 'RETRY_FAILED'; campaignId: string }
  | { type: 'REOPEN_ACCOUNT_TAB'; accountKey: string; dedicatedWindow?: boolean }
  | { type: 'TEST_BACKGROUND_DRAFT'; accountKey: string }
  | { type: 'GITHUB_INSPECT_ONE'; campaignId: string; recipientId: string }
  | { type: 'GITHUB_INSPECT_ALL'; campaignId: string; onlyPending?: boolean }
  | { type: 'GITHUB_CANCEL_BATCH'; campaignId: string }
  | { type: 'XPIKI_LIST_MODELS'; baseUrl?: string; apiKey?: string }
  | { type: 'XPIKI_TEST_CONNECTION'; baseUrl?: string; apiKey?: string; model?: string }
  | {
      type: 'XPIKI_TAILOR_ONE';
      campaignId: string;
      recipientId: string;
    }
  | {
      type: 'XPIKI_TAILOR_ALL';
      campaignId: string;
      onlyMissing?: boolean;
    }
  | {
      type: 'XPIKI_PARSE_CONTACTS';
      rawText: string;
    }
  | { type: 'OPEN_DASHBOARD'; hash?: string };
