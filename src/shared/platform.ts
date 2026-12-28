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
  const trimmed = (email ?? '').trim().toLowerCase();
  return (
    /^tab-\d+@/i.test(trimmed) ||
    /^zoho-account@/i.test(trimmed) ||
    /^gmail-u\d+@mail\.google\.com$/i.test(trimmed) ||
    /^outlook-account@/i.test(trimmed)
  );
}

/**
 * Collapses mail.zoho.com and workplace.zoho.com into the same regional Zoho domain (zoho.com),
 * since all tabs on a Zoho region share one cookie session in Chrome.
 */
export function normalizeZohoRegionHost(host: string): string {
  const lower = (host || '').trim().toLowerCase();
  const stripped = lower.replace(/^(?:mail|workplace)\./i, '');
  return stripped || 'zoho.com';
}

/**
 * Builds a deterministic session-scoped fallback email when the mail provider hides the user's
 * address from the DOM, preventing multiple tabs of the same account from creating duplicates.
 */
export function makeFallbackAccountEmail(
  provider: 'outlook' | 'gmail' | 'zoho',
  host: string,
  origin: string,
): string {
  if (provider === 'zoho') {
    return `zoho-account@${normalizeZohoRegionHost(host)}`;
  }
  if (provider === 'gmail') {
    const slotMatch = (origin || '').match(/\/mail\/u\/(\d+)/i);
    const slot = slotMatch ? slotMatch[1] : '0';
    return `gmail-u${slot}@mail.google.com`;
  }
  return `outlook-account@${(host || 'outlook.live.com').trim().toLowerCase()}`;
}
