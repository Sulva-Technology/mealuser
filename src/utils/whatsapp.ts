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
