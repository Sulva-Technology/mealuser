import { describe, expect, it } from 'vitest';
import {
  PENDING_WHATSAPP_CODE_KEY,
  PENDING_WHATSAPP_CODE_MAX_AGE_MS,
  clearPendingWhatsAppCode,
  extractWhatsAppCodeFromHash,
  readPendingWhatsAppCode,
  rememberPendingWhatsAppCode,
  formatWhatsAppCodeInput,
  isCompleteWhatsAppCode,
  normalizeWhatsAppCode
} from '../utils/whatsapp';

describe('WhatsApp link code helpers', () => {
  it('normalizes pasted codes: case, dashes, spaces and junk', () => {
    expect(normalizeWhatsAppCode(' abcd-2345 ')).toBe('ABCD2345');
    expect(normalizeWhatsAppCode('ABCD 2345\n')).toBe('ABCD2345');
    expect(normalizeWhatsAppCode('*ABCD-2345*')).toBe('ABCD2345');
  });

  it('formats as the user types, inserting the dash after four characters', () => {
    expect(formatWhatsAppCodeInput('ab')).toBe('AB');
    expect(formatWhatsAppCodeInput('abcd')).toBe('ABCD');
    expect(formatWhatsAppCodeInput('abcde')).toBe('ABCD-E');
    expect(formatWhatsAppCodeInput('abcd2345')).toBe('ABCD-2345');
  });

  it('never grows past eight characters', () => {
    expect(formatWhatsAppCodeInput('abcd23456789')).toBe('ABCD-2345');
  });

  it('is idempotent so re-formatting its own output is stable', () => {
    const once = formatWhatsAppCodeInput('abcd2345');
    expect(formatWhatsAppCodeInput(once)).toBe(once);
  });

  it('is complete only at exactly eight valid characters', () => {
    expect(isCompleteWhatsAppCode('ABCD-234')).toBe(false);
    expect(isCompleteWhatsAppCode('ABCD-2345')).toBe(true);
    expect(isCompleteWhatsAppCode('abcd2345')).toBe(true);
    expect(isCompleteWhatsAppCode('')).toBe(false);
  });
});

describe('WhatsApp link code carried in the URL', () => {
  const memory = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k)
    };
  };

  it('reads the code from the whatsapp route only', () => {
    expect(extractWhatsAppCodeFromHash('#/whatsapp?code=ABCD2345')).toBe('ABCD2345');
    expect(extractWhatsAppCodeFromHash('#/whatsapp?code=abcd-2345')).toBe('ABCD2345');
    expect(extractWhatsAppCodeFromHash('#/profile?code=ABCD2345')).toBeUndefined();
    expect(extractWhatsAppCodeFromHash('#/whatsapp')).toBeUndefined();
    expect(extractWhatsAppCodeFromHash('#/whatsapp?code=short')).toBeUndefined();
  });

  it('remembers a code and gives it back while fresh', () => {
    const storage = memory();
    rememberPendingWhatsAppCode(storage, 'abcd-2345', 1_000);
    expect(readPendingWhatsAppCode(storage, 2_000)).toBe('ABCD2345');
  });

  it('drops a code that is too old', () => {
    const storage = memory();
    rememberPendingWhatsAppCode(storage, 'ABCD2345', 0);
    expect(readPendingWhatsAppCode(storage, PENDING_WHATSAPP_CODE_MAX_AGE_MS + 1)).toBeUndefined();
    expect(storage.getItem(PENDING_WHATSAPP_CODE_KEY)).toBeNull();
  });

  it('drops corrupt entries and clears on request', () => {
    const storage = memory();
    storage.setItem(PENDING_WHATSAPP_CODE_KEY, '{not json');
    expect(readPendingWhatsAppCode(storage)).toBeUndefined();
    rememberPendingWhatsAppCode(storage, 'ABCD2345');
    clearPendingWhatsAppCode(storage);
    expect(readPendingWhatsAppCode(storage)).toBeUndefined();
  });
});
