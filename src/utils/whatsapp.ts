// Helpers for the WhatsApp ordering link screen. Pure so they are easy to test.

const CODE_LENGTH = 8;

/** Uppercases and strips everything except letters and digits (dashes, spaces, pasted junk). */
export function normalizeWhatsAppCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Display form while typing: ABCD-2345. Never longer than 8 characters. */
export function formatWhatsAppCodeInput(raw: string): string {
  const code = normalizeWhatsAppCode(raw).slice(0, CODE_LENGTH);
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function isCompleteWhatsAppCode(raw: string): boolean {
  return normalizeWhatsAppCode(raw).length === CODE_LENGTH;
}

// ---- Link code carried in the chat link (#/whatsapp?code=ABCD2345) -----------------------
//
// The bot's welcome message links to the app with the code already in the URL so a brand-new
// customer can sign up and end up linked without typing anything. The code is kept in
// localStorage until the customer is signed in and onboarded, because sign-up and onboarding
// replace the URL.

export const PENDING_WHATSAPP_CODE_KEY = 'md_pending_whatsapp_code';
export const WHATSAPP_LINK_ERROR_KEY = 'md_whatsapp_link_error';
// Matches the server-side code lifetime (30 minutes) with a little slack.
export const PENDING_WHATSAPP_CODE_MAX_AGE_MS = 35 * 60 * 1000;

type PendingCode = { code: string; savedAt: number };

/** Reads `code` from a hash like "#/whatsapp?code=ABCD-2345". Returns undefined if absent/invalid. */
export function extractWhatsAppCodeFromHash(hash: string): string | undefined {
  const query = hash.split('?')[1];
  if (query === undefined) return undefined;
  const path = hash.replace(/^#/, '').split('?')[0];
  if (path !== '/whatsapp') return undefined;
  const raw = new URLSearchParams(query).get('code');
  if (raw === null) return undefined;
  const code = normalizeWhatsAppCode(raw);
  return code.length === CODE_LENGTH ? code : undefined;
}

export function rememberPendingWhatsAppCode(
  storage: Pick<Storage, 'setItem'>,
  code: string,
  now: number = Date.now()
): void {
  const value: PendingCode = { code: normalizeWhatsAppCode(code), savedAt: now };
  storage.setItem(PENDING_WHATSAPP_CODE_KEY, JSON.stringify(value));
}

/** The remembered code, or undefined when none is saved or it is too old to still work. */
export function readPendingWhatsAppCode(
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
  now: number = Date.now()
): string | undefined {
  const raw = storage.getItem(PENDING_WHATSAPP_CODE_KEY);
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingCode>;
    if (
      typeof parsed.code === 'string' &&
      typeof parsed.savedAt === 'number' &&
      isCompleteWhatsAppCode(parsed.code) &&
      now - parsed.savedAt <= PENDING_WHATSAPP_CODE_MAX_AGE_MS
    ) {
      return normalizeWhatsAppCode(parsed.code);
    }
  } catch {
    // fall through: corrupt entries are dropped below
  }
  storage.removeItem(PENDING_WHATSAPP_CODE_KEY);
  return undefined;
}

export function clearPendingWhatsAppCode(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(PENDING_WHATSAPP_CODE_KEY);
}
