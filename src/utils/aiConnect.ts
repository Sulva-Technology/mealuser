// Helpers for connecting AI assistants (ChatGPT, Claude, ...) to MealDirect. Pure so they are easy
// to test.
//
// Flow: the AI app sends the customer to Supabase Auth, which redirects to this app at
// /oauth/consent?authorization_id=... . The customer signs in (or signs up and finishes
// onboarding), approves, and is sent back to the AI app. Sign-in and onboarding can replace the
// URL, so the authorization id is kept in sessionStorage until it is used.

export const OAUTH_CONSENT_PATH = '/oauth/consent';
export const PENDING_AUTHORIZATION_KEY = 'md_pending_oauth_authorization';
// Supabase authorization requests are short-lived; keep the pending id a little longer.
export const PENDING_AUTHORIZATION_MAX_AGE_MS = 15 * 60 * 1000;

/** The URL customers paste into ChatGPT / Claude as a custom connector. */
export const MEALDIRECT_MCP_URL = 'https://api.mealdirectly.com/v1/mcp';

const AUTHORIZATION_ID = /^[A-Za-z0-9_-]{8,128}$/;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
type PendingAuthorization = { id: string; savedAt: number };

/** authorization_id from /oauth/consent?authorization_id=..., or undefined. */
export function extractAuthorizationId(pathname: string, search: string): string | undefined {
  if (pathname.replace(/\/+$/, '') !== OAUTH_CONSENT_PATH) return undefined;
  const id = new URLSearchParams(search).get('authorization_id') ?? '';
  return AUTHORIZATION_ID.test(id) ? id : undefined;
}

export function rememberPendingAuthorization(storage: Storage, id: string, now = Date.now()): void {
  storage.setItem(PENDING_AUTHORIZATION_KEY, JSON.stringify({ id, savedAt: now } satisfies PendingAuthorization));
}

export function readPendingAuthorization(storage: Storage, now = Date.now()): string | undefined {
  const raw = storage.getItem(PENDING_AUTHORIZATION_KEY);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingAuthorization>;
    if (
      typeof parsed.id === 'string' &&
      AUTHORIZATION_ID.test(parsed.id) &&
      typeof parsed.savedAt === 'number' &&
      now - parsed.savedAt <= PENDING_AUTHORIZATION_MAX_AGE_MS
    ) {
      return parsed.id;
    }
  } catch {
    // fall through: corrupt entry
  }
  storage.removeItem(PENDING_AUTHORIZATION_KEY);
  return undefined;
}

export function clearPendingAuthorization(storage: Storage): void {
  storage.removeItem(PENDING_AUTHORIZATION_KEY);
}

/** Only ever navigate to a real web URL (never javascript:, data:, ...). */
export function safeRedirectUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const SCOPE_LABELS: Record<string, string> = {
  openid: 'Confirm who you are',
  email: 'See your email address',
  profile: 'See your name',
  phone: 'See your phone number'
};

export function describeScopes(scopes: readonly string[]): string[] {
  return scopes.map((scope) => SCOPE_LABELS[scope] ?? scope);
}
