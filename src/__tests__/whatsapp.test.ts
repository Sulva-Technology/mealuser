import { describe, expect, it } from 'vitest';
import {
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
