export type BuildTarget = 'firefox' | 'chrome';

declare const __MAILMATE_TARGET__: BuildTarget | undefined;

export function getBuildTarget(): BuildTarget {
  try {
    if (typeof __MAILMATE_TARGET__ === 'string' && __MAILMATE_TARGET__ === 'chrome') {
      return 'chrome';
    }
  } catch {
    // Running inside Vitest / Node without Vite define
  }
  return 'firefox';
}

export function isChromeBuild(): boolean {
  return getBuildTarget() === 'chrome';
}

export function getAppDisplayName(): string {
  return isChromeBuild() ? 'MailMate for Gmail & Zoho Mail' : 'MailMate for Outlook';
}

export function getSupportedProvidersLabel(): string {
  return isChromeBuild() ? 'Gmail & Zoho Mail' : 'Outlook';
}

export function getBrowserDisplayName(): string {
  return isChromeBuild() ? 'Chrome' : 'Firefox';
}

export function isAllowedProviderForBuild(provider?: string): boolean {
  if (isChromeBuild()) {
    return provider === 'gmail' || provider === 'zoho';
  }
  return provider === 'outlook';
}

export function isPlaceholderEmail(email?: string): boolean {
  return /^tab-\d+@/i.test((email ?? '').trim());
}
