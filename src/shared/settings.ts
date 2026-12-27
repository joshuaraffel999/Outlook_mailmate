import browser from 'webextension-polyfill';
import type { AppSettings } from './types';

const SETTINGS_KEY = 'mailmate_app_settings_v1';

export const DEFAULT_XPIKI_BASE_URL = 'https://api.xpiki.com/v1';

export const DEFAULT_SETTINGS: AppSettings = {
  ai: {
    baseUrl: DEFAULT_XPIKI_BASE_URL,
    apiKey: '',
    defaultModel: 'gpt-4o-mini',
    temperature: 0.7,
    maxConcurrency: 3,
  },
  github: {
    personalAccessToken: '',
  },
  behavior: {
    notificationsEnabled: true,
    maxConcurrentAccounts: 10,
  },
  defaultSchedule: {
    preset: 'safe',
    mainIntervalSec: 90,
    randomEnabled: true,
    jitterPercent: 30,
    dailyLimit: 200,
    dryRunMode: 'off',
  },
  savedTailorPrompts: [],
};

function hasBrowserStorage(): boolean {
  return Boolean(typeof browser !== 'undefined' && browser?.storage?.local);
}

export async function loadSettings(): Promise<AppSettings> {
  if (!hasBrowserStorage()) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  const raw = await browser.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<AppSettings> | undefined;
  if (!stored) {
    return structuredClone(DEFAULT_SETTINGS);
  }
  return {
    ai: { ...DEFAULT_SETTINGS.ai, ...(stored.ai ?? {}) },
    github: {
      personalAccessToken: stored.github?.personalAccessToken ?? '',
    },
    behavior: { ...DEFAULT_SETTINGS.behavior, ...(stored.behavior ?? {}) },
    defaultSchedule: {
      ...DEFAULT_SETTINGS.defaultSchedule,
      ...(stored.defaultSchedule ?? {}),
    },
    savedTailorPrompts: Array.isArray(stored.savedTailorPrompts)
      ? stored.savedTailorPrompts
      : [],
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (!hasBrowserStorage()) return;
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}
