import { describe, expect, it } from 'vitest';
import {
  PENDING_AUTHORIZATION_KEY,
  PENDING_AUTHORIZATION_MAX_AGE_MS,
  clearPendingAuthorization,
  describeScopes,
  extractAuthorizationId,
  readPendingAuthorization,
  rememberPendingAuthorization,
  safeRedirectUrl
} from '../utils/aiConnect';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    values
  };
}

describe('AI assistant connect helpers', () => {
  it('reads the authorization id only on the consent path', () => {
    expect(extractAuthorizationId('/oauth/consent', '?authorization_id=abc123XYZ_-')).toBe('abc123XYZ_-');
    expect(extractAuthorizationId('/oauth/consent/', '?authorization_id=abc123XYZ')).toBe('abc123XYZ');
    expect(extractAuthorizationId('/', '?authorization_id=abc123XYZ')).toBeUndefined();
    expect(extractAuthorizationId('/oauth/consent', '?authorization_id=../../x')).toBeUndefined();
    expect(extractAuthorizationId('/oauth/consent', '')).toBeUndefined();
  });

  it('keeps the pending id through sign-in, then expires it', () => {
    const storage = memoryStorage();
    rememberPendingAuthorization(storage, 'abcdefgh12', 1_000);
    expect(readPendingAuthorization(storage, 2_000)).toBe('abcdefgh12');
    expect(readPendingAuthorization(storage, 1_000 + PENDING_AUTHORIZATION_MAX_AGE_MS + 1)).toBeUndefined();
    expect(storage.values.has(PENDING_AUTHORIZATION_KEY)).toBe(false);
  });

  it('drops corrupt entries and clears on demand', () => {
    const storage = memoryStorage();
    storage.setItem(PENDING_AUTHORIZATION_KEY, '{not json');
    expect(readPendingAuthorization(storage)).toBeUndefined();
    rememberPendingAuthorization(storage, 'abcdefgh12');
    clearPendingAuthorization(storage);
    expect(readPendingAuthorization(storage)).toBeUndefined();
  });

  it('only redirects to web URLs', () => {
    expect(safeRedirectUrl('https://chatgpt.com/connector_platform_oauth_redirect?code=1')).toContain('https://chatgpt.com/');
    expect(safeRedirectUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeRedirectUrl('data:text/html,hi')).toBeUndefined();
    expect(safeRedirectUrl(42)).toBeUndefined();
  });

  it('turns scopes into plain words', () => {
    expect(describeScopes(['openid', 'email', 'custom'])).toEqual([
      'Confirm who you are',
      'See your email address',
      'custom'
    ]);
  });
});
