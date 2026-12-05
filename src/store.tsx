import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  UserProfile,
  Cart,
  CartItem,
  Order,
  OrderStatus,
  OrderStatusHistory,
  Notification as AppNotification,
  Escalation,
  Review,
  RoutePath,
  OrderQuote,
  MenuItemReview,
  Campus,
  PresetLocation,
  DeliverySlot,
  Vendor,
  MenuItem,
  ServerQuote,
  PaymentStatusResult,
  MyReferral,
  PaymentMethod,
  Wallet,
  WalletLedgerEntry,
  WhatsAppLinkStatus
} from './types';
import { normalizeWhatsAppCode } from './utils/whatsapp';

// Options for order creation / checkout (v2 wallet + fee model).
export interface OrderOptions {
  paymentMethod?: PaymentMethod;
  pointDelivery?: boolean;
}
import { isSlotAvailable } from './utils/helpers';
import { triggerVibration, VIBE_PATTERNS } from './utils/vibe';
import { setMonitoringUser } from './utils/monitoring';
import { trackFunnel } from './utils/analytics';
import { getMessagingIfSupported } from './utils/firebase';
import { getToken, deleteToken, onMessage } from 'firebase/messaging';

// Guard so repeated enable/disable cycles don't stack foreground listeners.
let fcmForegroundBound = false;

// Module-level guard so a double-click / re-render can never fire two concurrent
// checkout→pay flows (which would create two orders). Complements the backend
// Idempotency-Key and the per-view "processing" disabled state.
let checkoutInFlight = false;

// Tokens minted before the FCM migration are stringified W3C PushSubscriptions
// ('{"endpoint":"https://fcm.googleapis.com/fcm/send/..."}'). Their embedded
// slashes break the DELETE-by-path route (→ 404), so they must never be sent to
// the backend — detect and purge them client-side instead. Real FCM registration
// tokens are opaque strings that never start with '{'.
function isLegacyPushSubscriptionToken(t: string | null): boolean {
  return !!t && t.trimStart().startsWith('{');
}

// Best-effort teardown of any native PushManager subscription left over from the
// pre-FCM implementation, so the browser isn't holding a dead VAPID subscription.
async function unsubscribeLegacyNativePush(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    const sub = await reg?.pushManager?.getSubscription?.();
    await sub?.unsubscribe();
  } catch {
    /* ignore — nothing to clean up */
  }
}

// Must match the BFF mount in server.ts (app.use('/api/v1', ...)). A bare '/v1'
// default hits no Express route → Vite returns 404 on every call.
const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api/v1';
// Anonymous catalog passthrough. When using the BFF (default), public discovery
// endpoints are served unauthenticated at /api/public. When VITE_API_BASE_URL points
// straight at the backend, those endpoints are already public there, so reuse it.
const PUBLIC_CATALOG_BASE = API_BASE === '/api/v1' ? '/api/public' : API_BASE;
const AUTH_BASE = '/api/auth';
const CSRF_COOKIE = 'md_csrf';
export const MAX_AVATAR_UPLOAD_BYTES = 2 * 1024 * 1024;
export const ALLOWED_AVATAR_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

type ApiRequestImpl = (
  path: string,
  method?: string,
  body?: any,
  token?: string | null,
  extraHeaders?: Record<string, string>
) => Promise<any>;

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split('; ')
    .find(part => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.split('=').slice(1).join('=')) : null;
}

// Idempotency-Key for mutating POSTs so retries/double-clicks don't duplicate
function newIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch {}
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function unwrapEnvelope(json: any) {
  if (json && typeof json === 'object' && 'data' in json && !('accessToken' in json)) {
    return json.data;
  }
  return json;
}

function csrfHeaders(method: string) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return {};
  const csrf = readCookie(CSRF_COOKIE);
  return csrf ? { 'X-MealDirect-CSRF': csrf } : {};
}

// Auth calls run against a serverless BFF that cold-starts, and mobile/campus
// networks drop connections. A bare fetch() surfaces the raw "Failed to fetch" to
// the user and gives the request no time budget, so wrap it with a timeout and a
// single retry on transient network errors (never on an HTTP error response — a
// 4xx is a real answer, not a blip).
const AUTH_TIMEOUT_MS = 20_000;

async function authRequest(path: string, method = 'POST', body: any = null): Promise<any> {
  const doFetch = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
    try {
      return await fetch(`${AUTH_BASE}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json'
        },
        credentials: 'same-origin',
        body: body ? JSON.stringify(body) : null,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let response: Response;
  try {
    response = await doFetch();
  } catch (networkErr) {
    // fetch() rejects only on network failure/abort — retry once, then give the
    // caller a friendly, actionable message instead of the raw browser error.
    try {
      response = await doFetch();
    } catch {
      console.warn(`Auth network error [${method} ${path}]:`, networkErr);
      const err = new Error(
        'Network error — check your connection and try again. If it keeps failing, disable browser extensions or try another network.'
      );
      (err as any).network = true;
      throw err;
    }
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const rawMessage = errorData?.error?.message || errorData?.message;
    // Never show a serialized object ("{}", "[object Object]") — upstream auth
    // failures have surfaced that way. Fall back to a readable message instead.
    const readable =
      typeof rawMessage === 'string' && rawMessage.trim() && !/^(\{\s*\}|\[object Object\])$/.test(rawMessage.trim());
    const err = new Error(
      readable ? rawMessage : `We could not complete that right now (HTTP ${response.status}). Please try again in a few minutes.`
    );
    // Preserve the HTTP status so callers can distinguish e.g. 401 (bad creds)
    // from 403 (valid creds, wrong portal) without parsing the message.
    (err as any).status = response.status;
    throw err;
  }
  if (response.status === 204) return null;
  return response.json();
}

// Supabase/GoTrue reports "Email not confirmed" (and localized variants) when a
// user signs in before clicking the confirmation link. Detect that so we can show
// a friendly "check your email app" prompt instead of a raw error.
export function isEmailUnconfirmedError(message?: string | null): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  return (
    m.includes('not confirmed') ||
    m.includes('email confirmation') ||
    m.includes('confirm your email') ||
    m.includes('verify your email') ||
    m.includes('email not verified')
  );
}

export async function apiRequest(path: string, method = 'GET', body: any = null, _token?: string | null, extraHeaders?: Record<string, string>): Promise<any> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...csrfHeaders(method),
    ...(extraHeaders || {})
  };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: body ? JSON.stringify(body) : null
    });
  } catch (error) {
    console.warn(`API network error [${method} ${path}]:`, error);
    throw error;
  }

  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent('md:logout'));
    throw new Error('Session expired. Please sign in again.');
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const err = new Error(errorData?.error?.message || errorData?.message || `HTTP ${response.status}`);
    // Preserve status + backend error code so callers can branch on specific
    // validation failures (e.g. VALIDATION_FAILED for the large-order surcharge).
    (err as any).status = response.status;
    (err as any).code = errorData?.error?.code || errorData?.code;
    // e.g. wallet 402 carries details.shortfallKobo
    (err as any).details = errorData?.error?.details || errorData?.details;
    throw err;
  }

  if (response.status === 204) return null;
  const json = await response.json();
  return unwrapEnvelope(json);
}

export function validateAvatarFile(file: Pick<File, 'type' | 'size'>): string | null {
  if (!ALLOWED_AVATAR_CONTENT_TYPES.includes(file.type as typeof ALLOWED_AVATAR_CONTENT_TYPES[number])) {
    return 'Avatar must be a JPEG, PNG, or WebP image.';
  }
  if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
    return 'Avatar image must be 2 MB or smaller.';
  }
  return null;
}

export async function uploadProfileAvatar(
  file: File,
  deps: { apiRequestImpl?: ApiRequestImpl; fetchImpl?: typeof fetch } = {}
): Promise<UserProfile> {
  const validationError = validateAvatarFile(file);
  if (validationError) throw new Error(validationError);

  const request = deps.apiRequestImpl || apiRequest;
  const fetcher = deps.fetchImpl || fetch;
  const signed = await request('/me/avatar/upload-url', 'POST', {
    contentType: file.type,
    sizeBytes: file.size
  });
  const uploadUrl = signed?.uploadUrl;
  const key = signed?.key;
  if (!uploadUrl || !key) {
    throw new Error('Avatar upload URL was not returned by the server.');
  }

  const uploadResponse = await fetcher(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': file.type },
    body: file
  });
  if (!uploadResponse.ok) {
    throw new Error(`Avatar upload failed with HTTP ${uploadResponse.status}.`);
  }

  const confirmed = await request('/me/avatar/confirm', 'POST', { key });
  return mapMeSession(confirmed);
}

export function stripEphemeralUserProfileFields(user: UserProfile): UserProfile {
  const { avatarUrl: _avatarUrl, ...persistable } = user;
  return persistable;
}

// Anonymous catalog discovery (campus dispatch terminals + delivery slots).
// These backend endpoints are public, but the authenticated apiRequest proxy attaches
// the user's token, which makes the backend enforce campus membership and 403 during
// onboarding (before the user has joined any campus). This hits the BFF's unauthenticated
// passthrough so the backend serves them publicly. Returns the unwrapped envelope array.
export async function publicCatalogRequest(path: string): Promise<any> {
  const response = await fetch(`${PUBLIC_CATALOG_BASE}${path}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'same-origin'
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData?.error?.message || errorData?.message || `HTTP ${response.status}`);
  }
  if (response.status === 204) return null;
  return unwrapEnvelope(await response.json());
}

interface RouterState {
  path: string;
  params: Record<string, string>;
}

interface MealDirectContextType {
  // Session / User Profile
  user: UserProfile | null;
  onboardingData: { phone: string; campusId: string; locationId: string } | null;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<{ needsConfirmation: boolean }>;
  requestPasswordReset: (email: string) => Promise<void>;
  resendConfirmation: (email: string) => Promise<void>;
  // Set when the app is opened via a Supabase password-reset link (/auth/callback).
  // `reset` → show the "choose a new password" form; `error` → the link was
  // invalid/expired. Null in the normal app.
  passwordRecovery: { mode: 'reset' } | { mode: 'error'; message: string } | null;
  updatePassword: (newPassword: string) => Promise<void>;
  exitPasswordRecovery: () => void;
  completeOnboarding: (fullName: string, phone: string, campusId: string, locationId: string) => Promise<void>;
  updateProfile: (fullName: string, phone: string, campusId: string, defaultLocationId: string) => Promise<void>;
  uploadAvatar: (file: File) => Promise<void>;
  signOut: () => void;

  // Catalog
  campuses: Campus[];
  locations: PresetLocation[];
  deliverySlots: DeliverySlot[];
  vendors: Vendor[];
  menuItems: MenuItem[];

  // Routing
  router: RouterState;
  navigateTo: (path: string) => void;
  goBack: () => void;

  // Cart
  cart: Cart | null;
  addToCart: (vendorId: string, item: CartItem) => void;
  addItemsToCart: (vendorId: string, items: CartItem[]) => void;
  updateCartItemQuantity: (menuItemId: string, quantity: number) => void;
  removeFromCart: (menuItemId: string) => void;
  clearCart: () => void;
  setCartDateTimeLocation: (date: string, slotId: string, locationId: string) => void;
  setCartFulfillmentType: (type: 'delivery' | 'pickup') => void;
  getCartQuote: () => OrderQuote;
  fetchOrderQuote: (promotionCode?: string, paymentMethod?: PaymentMethod) => Promise<ServerQuote | null>;
  validatePromo: (code: string) => Promise<{ valid: boolean; discountKobo: number; message?: string }>;
  // Restore the cart snapshot stashed at checkout, so a cancelled/failed payment
  // doesn't drop the user on an empty cart. True if a snapshot was restored.
  restoreCheckoutCart: () => boolean;
  clearCheckoutCartBackup: () => void;

  // Orders
  orders: Order[];
  createOrder: (specialInstructions?: string, promotionCode?: string, acceptLargeOrderSurcharge?: boolean, roomNumber?: string, opts?: OrderOptions) => Promise<Order>;
  checkoutAndPay: (specialInstructions?: string, promotionCode?: string, acceptLargeOrderSurcharge?: boolean, roomNumber?: string, opts?: OrderOptions) => Promise<{ order: Order; authorizationUrl?: string; accessCode?: string }>;
  getWallet: () => Promise<Wallet | null>;
  getWalletLedger: () => Promise<WalletLedgerEntry[]>;
  requestDedicatedAccount: () => Promise<Wallet | null>;
  getWhatsAppLink: () => Promise<WhatsAppLinkStatus | null>;
  linkWhatsApp: (code: string) => Promise<WhatsAppLinkStatus>;
  unlinkWhatsApp: () => Promise<void>;
  startWalletTopup: (amountKobo: number) => Promise<{ authorizationUrl: string; accessCode?: string; reference: string }>;
  quoteWalletTopup: (amountKobo: number) => Promise<{ amountKobo: number; feeKobo: number; chargeKobo: number } | null>;
  registerDeviceToken: (options?: { silent?: boolean }) => Promise<boolean>;
  unregisterDeviceToken: () => Promise<boolean>;
  payOrder: (orderId: string) => Promise<{ authorizationUrl: string; accessCode?: string }>;
  refreshOrder: (orderId: string) => Promise<Order | null>;
  fetchPaymentStatus: (orderId: string) => Promise<PaymentStatusResult | null>;
  progressOrderStatus: (orderId: string) => void; // Pulls latest authoritative status from backend
  reorderOrder: (orderId: string) => void;

  // Escalations
  escalations: Escalation[];
  createEscalation: (orderId: string, category: Escalation['category'], description: string) => Promise<void>;

  // Reviews
  reviews: Review[];
  createReview: (orderId: string, rating: number, comment: string) => Promise<void>;
  menuItemReviews: MenuItemReview[];
  createMenuItemReview: (menuItemId: string, rating: number, comment: string, userName?: string) => void;

  // Notifications
  notifications: AppNotification[];
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  // Pull fresh orders + notifications from the backend on demand (real pull-to-refresh).
  refreshUserData: () => Promise<void>;

  // Connection & Offline simulated states
  isOnline: boolean;
  setOnlineStatus: (status: boolean) => void;
  lastSyncTime: string;

  // Global Context Helpers
  currentDate: string;
  currentSlotId: string;
  currentLocationId: string;
  setCurrentDateTimeLocation: (date: string, slotId: string, locationId: string) => void;

  // Local live in-app alert notification
  activeInAppAlert: { id: string; orderId: string; orderNumber: string; title: string; message: string; timestamp: string } | null;
  dismissInAppAlert: () => void;

  // Saved Delivery Locations
  savedLocationIds: string[];
  toggleSaveLocation: (locationId: string) => void;

  // Saved Favorite Dishes
  favoriteItemIds: string[];
  toggleFavoriteItem: (itemId: string) => void;

  // Referrals
  referral: MyReferral | null;
  // Pull the user's referral code + referred count (GET /referrals/me).
  fetchReferral: () => Promise<MyReferral | null>;
  // Bind the user to a referrer via their code (POST /referrals/redeem). Only valid
  // before onboarding completes; throws with the backend message on invalid/self/used.
  redeemReferral: (code: string) => Promise<void>;
  // Referral code captured from a `?ref=` invite link, to prefill the onboarding field.
  pendingReferralCode: string | null;
}

// Referral codes are 8 Crockford base32 chars (no I, L, O, U), case-insensitive.
const REFERRAL_CODE_PATTERN = /^[0-9A-HJ-NP-TV-Z]{8}$/;
const PENDING_REFERRAL_KEY = 'md_pending_ref';

export function normalizeReferralCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidReferralCode(raw: string): boolean {
  return REFERRAL_CODE_PATTERN.test(normalizeReferralCode(raw));
}

// Read a referral code from the invite link's query string (e.g. https://app/?ref=K7M2QX9A).
// The app uses hash routing, so the code rides in window.location.search before the hash.
function readReferralFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = new URLSearchParams(window.location.search).get('ref');
    if (raw && isValidReferralCode(raw)) return normalizeReferralCode(raw);
  } catch {
    /* malformed query — ignore */
  }
  return null;
}

const MealDirectContext = createContext<MealDirectContextType | undefined>(undefined);

// Helper to extract path & params (e.g. /vendors/ven_grill or /orders/ord_123/escalate)
function parseLocation(): RouterState {
  const hash = window.location.hash || '#/';
  // A Supabase auth callback lands with the session/error in the hash
  // (#access_token=... / #error=...), which is not an app route. Treat it as the
  // root so the router key stays stable while ResetPasswordView (driven by
  // store.passwordRecovery) handles it.
  if (hash.startsWith('#access_token') || hash.startsWith('#error')) {
    return { path: '/', params: {} };
  }
  const path = hash.replace('#', '').split('?')[0];

  const params: Record<string, string> = {};
  
  // Custom segment matchers
  if (path.startsWith('/vendors/')) {
    const parts = path.split('/');
    if (parts[2]) params.vendorId = parts[2];
  } else if (path.startsWith('/payment/status/')) {
    const parts = path.split('/');
    if (parts[3]) params.orderId = parts[3];
  } else if (path.startsWith('/orders/')) {
    const parts = path.split('/');
    if (parts[2]) params.orderId = parts[2];
    if (parts[3] === 'escalate') params.action = 'escalate';
    if (parts[3] === 'review') params.action = 'review';
    if (parts[3] === 'receipt') params.action = 'receipt';
  }

  return { path, params };
}

// Detect a Supabase auth callback landing (/auth/callback). After the user opens
// the emailed recovery link, Supabase's /auth/v1/verify redirects here with the
// session in the URL hash: `#access_token=...&type=recovery` on success, or
// `#error=...&error_description=...` when the link is invalid/expired. Returns the
// recovery access token to complete the password reset, an error to display, or
// null when this isn't a recovery callback.
function parsePasswordRecovery(): { token: string } | { error: string } | null {
  const hash = window.location.hash || '';
  if (!hash.includes('access_token') && !hash.includes('error')) return null;

  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const accessToken = params.get('access_token');
  const type = params.get('type');
  const isRecoveryCallback = window.location.pathname === '/auth/callback' || type === 'recovery';

  if (accessToken && (type === 'recovery' || (type === null && isRecoveryCallback))) {
    return { token: accessToken };
  }

  const error = params.get('error_description') || params.get('error');
  if (error && isRecoveryCallback) {
    return { error };
  }
  return null;
}

// localStorage key holding the route to return to after the user signs back in.
const RETURN_PATH_KEY = 'md_return_path';
const PENDING_CHECKOUT_KEY = 'md_pending_checkout';

// Whether a path is safe to restore for ANY account after re-login.
// Excludes auth/onboarding plus user-specific deep links (a specific order,
// payment status) — restoring those for a different account could 404 or
// surface another user's data, so those fall back to /home.
function isRestorablePath(path: string): boolean {
  if (!path || path === '/' || path === '/onboarding') return false;
  const STATIC_SAFE = ['/home', '/vendors', '/cart', '/checkout', '/orders', '/notifications', '/profile'];
  if (STATIC_SAFE.includes(path)) return true;
  // Vendor detail is shared catalog data → safe to restore for anyone.
  if (path.startsWith('/vendors/')) return true;
  // /orders/:id, /payment/status/:id, etc. are account-specific → not safe.
  return false;
}

// Capture the current route at logout so we can return here after the next
// successful sign-in. Called for both manual and forced (session-expiry) logout.
function saveReturnPath() {
  const { path } = parseLocation();
  if (isRestorablePath(path)) {
    localStorage.setItem(RETURN_PATH_KEY, path);
  } else {
    localStorage.removeItem(RETURN_PATH_KEY);
  }
}

// Backend returns lowercase status strings (e.g. "pending_payment"); client uses UPPERCASE
export function normalizeStatus(raw: string | undefined | null): OrderStatus {
  if (!raw) return 'PENDING_PAYMENT';
  return raw.toUpperCase() as OrderStatus;
}

export function mapMeSession(raw: any): UserProfile {
  const session = raw?.profile || raw?.actor ? raw : { profile: raw, actor: raw };
  const profile = session.profile || {};
  const actor = session.actor || {};
  const activeMembership = Array.isArray(session.campuses)
    ? session.campuses.find((membership: any) => membership?.active) || session.campuses[0]
    : undefined;

  return {
    id: profile.id || actor.id || raw?.id || '',
    email: profile.email || actor.email || raw?.email || '',
    fullName: profile.displayName || raw?.fullName || raw?.displayName || '',
    phone: profile.phoneNumber || raw?.phone || raw?.phoneNumber || '',
    campusId: profile.defaultCampusId || raw?.campusId || raw?.defaultCampusId || activeMembership?.campusId || '',
    defaultLocationId: profile.defaultLocationId || raw?.defaultLocationId || '',
    avatarUrl: profile.avatarUrl || raw?.avatarUrl || actor.avatarUrl || undefined,
    isOnboarded: Boolean(profile.onboardingCompleted ?? raw?.isOnboarded ?? raw?.onboardingCompleted)
  };
}

export function mapNotification(raw: any): AppNotification {
  const aggregateType = String(raw.aggregateType || '').toLowerCase();
  const eventType = String(raw.eventType || '').toLowerCase();
  const type: AppNotification['type'] =
    aggregateType === 'order' || eventType.includes('order')
      ? 'order_status'
      : eventType.includes('escalation') || eventType.includes('support')
        ? 'support_update'
        : 'general';

  return {
    id: raw.id,
    title: raw.title || 'Meal Direct',
    message: raw.body || raw.message || '',
    createdAt: raw.createdAt || new Date().toISOString(),
    read: Boolean(raw.read || raw.readAt),
    type,
    orderId: aggregateType === 'order' ? raw.aggregateId : raw.orderId
  };
}

// True when the payment gateway/webhook recorded a successful charge for this
// payment snapshot — regardless of the order status. The webhook can settle the
// charge slightly AFTER the payment window "expires", leaving a paid order stuck
// showing EXPIRED. A confirmed payment must win over that stale status.
export function isPaymentConfirmed(payment: any): boolean {
  if (!payment) return false;
  const status = (payment.status || '').toLowerCase();
  return (
    status === 'success' ||
    status === 'successful' ||
    status === 'paid' ||
    !!payment.paidAt ||
    !!payment.verifiedAt ||
    (typeof payment.paidAmountKobo === 'number' && payment.paidAmountKobo > 0)
  );
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export function mapPaymentStatus(data: any): PaymentStatusResult {
  const rawOrderStatus = normalizeStatus(data?.orderStatus);
  const payment = data?.payment || null;
  const payStatus = (payment?.status || '').toLowerCase();
  const paymentConfirmed = isPaymentConfirmed(payment);
  // An unpaid EXPIRED order is still a payment-retry candidate in the customer app:
  // re-initializing Paystack should keep the order in the pending-payment lane.
  const orderStatus =
    rawOrderStatus === 'EXPIRED' && !paymentConfirmed ? 'PENDING_PAYMENT' : rawOrderStatus;
  const paid =
    paymentConfirmed ||
    (orderStatus !== 'PENDING_PAYMENT' && orderStatus !== 'CANCELLED' && orderStatus !== 'EXPIRED');
  // A confirmed payment overrides a stale EXPIRED/CANCELLED order status, so we
  // never send a genuinely-paid order to the "cancelled/expired" failure screen.
  const terminalFail =
    !paymentConfirmed &&
    (rawOrderStatus === 'CANCELLED' || payStatus === 'failed');
  return {
    orderStatus,
    paid,
    terminalFail,
    reference: payment?.providerReference || undefined,
    paidAmountKobo: typeof payment?.paidAmountKobo === 'number' ? payment.paidAmountKobo : undefined,
    expectedAmountKobo: typeof payment?.expectedAmountKobo === 'number' ? payment.expectedAmountKobo : undefined,
    paidAt: payment?.paidAt || payment?.verifiedAt || undefined,
    rawPaymentStatus: payStatus || undefined
  };
}

export function derivePaymentPollingState(args: {
  paymentStatus: { paid: boolean; terminalFail: boolean } | null;
  hasKnownOrder: boolean;
  attemptsExhausted: boolean;
  explicitCancel: boolean;
}): 'polling' | 'success' | 'cancelled' | 'not_found' | 'pending_verification' {
  if (args.explicitCancel) return 'cancelled';
  if (args.paymentStatus?.paid) return 'success';
  if (args.paymentStatus?.terminalFail) return 'cancelled';
  if (!args.attemptsExhausted) return 'polling';
  return args.hasKnownOrder ? 'pending_verification' : 'not_found';
}

// Human-readable titles for synthesized status-history entries
const STATUS_TITLES: Record<string, { title: string; description: string }> = {
  PENDING_PAYMENT: { title: 'Awaiting Payment', description: 'Order created. Awaiting payment confirmation.' },
  PAID: { title: 'Payment Confirmed 💳', description: 'Payment verified. Order submitted to the vendor.' },
  ACCEPTED: { title: 'Order Accepted 🧑‍🍳', description: 'The vendor confirmed receipt and is assembling your meal.' },
  PREPARING: { title: 'In the Kitchen 🔥', description: 'Your meal is being cooked.' },
  READY: { title: 'Packed & ready 📦', description: 'Your order is packed and ready for the rider.' },
  PICKED_UP: { title: 'Picked up by rider 🚴', description: 'Your rider has picked up your order.' },
  OUT_FOR_DELIVERY: { title: 'Out for delivery 📍', description: 'Your rider is on the way to you.' },
  DELIVERED: { title: 'Delivered 🏁', description: 'Your order has been delivered. Enjoy your meal!' },
  // CONFIRMED retained for legacy history rows only — v2 makes DELIVERED terminal.
  CONFIRMED: { title: 'Order Confirmed by Customer 👍', description: 'You confirmed successful delivery. Thank you!' },
  CANCELLED: { title: 'Order Cancelled', description: 'This order has been cancelled.' },
  EXPIRED: { title: 'Order Expired', description: 'Payment window elapsed before confirmation.' },
  REFUNDED: { title: 'Order Refunded', description: 'A refund was processed for this order.' },
  ESCALATED: { title: 'Case Escalated to Helpdesk ⚠️', description: 'A support investigation is in progress.' },
  ADMINISTRATIVELY_COMPLETED: { title: 'Completed', description: 'Order closed by support.' }
};

function mapOrderItem(raw: any, existing?: any) {
  return {
    menuItemId: raw.menuItemId,
    name: raw.itemName || raw.name || existing?.name || 'Item',
    priceKobo: raw.unitPriceKobo ?? raw.priceKobo ?? existing?.priceKobo ?? 0,
    quantity: raw.quantity ?? existing?.quantity ?? 1,
    soupName: raw.soupName ?? existing?.soupName ?? null
  };
}

// Preserve existing local history; append a new entry when server status advances
function buildStatusHistory(status: OrderStatus, s: any, existing?: Order): OrderStatusHistory[] {
  const history = existing?.statusHistory ? [...existing.statusHistory] : [];
  const last = history[history.length - 1];
  if (!last || last.status !== status) {
    const meta = STATUS_TITLES[status] || { title: status, description: '' };
    history.push({
      status,
      timestamp: s.updatedAt || s.paidAt || s.deliveredAt || new Date().toISOString(),
      title: meta.title,
      description: meta.description
    });
  }
  return history;
}

// Map a backend order (list or detail shape) into the client Order shape.
// Merges with an existing local order to preserve client-only fields.
export function normalizeOrder(s: any, existing?: Order): Order {
  let status = normalizeStatus(s.orderStatus || s.status);
  // If the backend still reports EXPIRED but the latest payment actually settled
  // (webhook landed after the payment window), treat the order as PAID so it no
  // longer surfaces as expired in the order history/timeline.
  if (status === 'EXPIRED') {
    status = isPaymentConfirmed(s.latestPayment) ? 'PAID' : 'PENDING_PAYMENT';
  }
  const items = Array.isArray(s.items) && s.items.length
    ? s.items.map((it: any, i: number) => mapOrderItem(it, existing?.items?.[i]))
    : (existing?.items || []);
  return {
    id: s.id || s.orderId,
    orderNumber: s.orderNumber || existing?.orderNumber || '',
    userId: s.customerId || existing?.userId || '',
    vendorId: s.vendorId || existing?.vendorId || '',
    campusId: s.campusId || existing?.campusId || '',
    // Pickup orders have no delivery location (locationId is null on the API).
    locationId: s.locationId || existing?.locationId || '',
    slotId: s.deliverySlotId || existing?.slotId || '',
    deliveryDate: s.serviceDate || existing?.deliveryDate || '',
    items,
    subtotalKobo: s.foodSubtotalKobo ?? existing?.subtotalKobo ?? 0,
    deliveryFeeKobo: s.deliveryFeeKobo ?? existing?.deliveryFeeKobo ?? 0,
    largeOrderSurchargeKobo: s.largeOrderSurchargeKobo ?? existing?.largeOrderSurchargeKobo ?? 0,
    totalKobo: s.totalKobo ?? existing?.totalKobo ?? 0,
    status,
    statusHistory: buildStatusHistory(status, s, existing),
    deliveryCode: s.deliveryCode ?? s.deliveryHandoff?.code ?? existing?.deliveryCode ?? null,
    deliveryHandoff: s.deliveryHandoff ?? existing?.deliveryHandoff ?? null,
    paymentReference: s.latestPayment?.providerReference || existing?.paymentReference,
    requestId: existing?.requestId || s.id,
    createdAt: s.createdAt || existing?.createdAt || new Date().toISOString(),
    hasEscalation: existing?.hasEscalation || false,
    hasReview: existing?.hasReview || false,
    specialInstructions: s.specialInstructions ?? existing?.specialInstructions,
    roomNumber: s.roomNumber ?? existing?.roomNumber ?? null,
    batchId: s.batchId ?? existing?.batchId ?? null,
    fulfillmentType: s.fulfillmentType === 'pickup' ? 'pickup' : (s.fulfillmentType === 'delivery' ? 'delivery' : (existing?.fulfillmentType ?? 'delivery')),
    pickupInstructions: s.pickupInstructions ?? existing?.pickupInstructions ?? null,
    pickupOpensAt: s.pickupOpensAt ?? existing?.pickupOpensAt ?? null,
    pickupClosesAt: s.pickupClosesAt ?? existing?.pickupClosesAt ?? null
  };
}

// Merge a server order list into local state: normalize + preserve local-only orders
export function mergeServerOrders(prev: Order[], serverList: any[]): Order[] {
  const byId = new Map(prev.map(o => [o.id, o]));
  const normalized = serverList.map(s => normalizeOrder(s, byId.get(s.id)));
  const serverIds = new Set(normalized.map(o => o.id));
  const localOnly = prev.filter(o => !serverIds.has(o.id));
  return [...normalized, ...localOnly];
}

// Normalize a backend CampusLocationRecordDto into the client PresetLocation shape
export function mapLocation(raw: any): PresetLocation {
  return {
    id: raw.id,
    campusId: raw.campusId,
    name: raw.name,
    zone: raw.zoneName || raw.zoneCode || 'Zone',
    type: String(raw.type).toLowerCase() === 'hostel' ? 'Hostel' : 'Department'
  };
}

// Normalize a backend DeliverySlotRecordDto into the client DeliverySlot shape
export function mapSlot(raw: any): DeliverySlot {
  const time = (raw.deliveryTime || raw.time || '').slice(0, 5); // "12:00:00" -> "12:00"
  return {
    id: raw.id,
    time,
    label: raw.name ? `${raw.name}${time ? ` (${time})` : ''}` : (raw.label || time)
  };
}

// The public catalog is expected to only serve active vendors, but defend against
// the backend leaking a suspended/deactivated/pending kitchen: never show a vendor
// whose payload explicitly reports a non-active status or active:false. Vendors with
// no status field (the documented CatalogVendorDto shape) are treated as visible.
export function isVendorPubliclyVisible(raw: any): boolean {
  if (raw?.active === false) return false;
  const status = String(raw?.status ?? '').toLowerCase();
  if (status && status !== 'approved' && status !== 'active') return false;
  return true;
}

// Normalize a backend CatalogVendorDto into the client Vendor shape (with safe defaults
// for fields the catalog endpoint doesn't supply, e.g. rating/reviewCount).
export function mapVendor(raw: any): Vendor {
  return {
    id: raw.id,
    name: raw.displayName || raw.name || 'Vendor',
    description: raw.description || '',
    imageUrl: firstNonEmptyString(raw.logoUrl, raw.imageUrl, raw.image_url, raw.photoUrl, raw.thumbnailUrl),
    rating: typeof raw.rating === 'number' ? raw.rating : (raw.ratingAverage ?? 0),
    reviewCount: typeof raw.reviewCount === 'number' ? raw.reviewCount : (raw.ratingCount ?? 0),
    featuredTags: raw.featuredTags || (raw.kitchenLocation ? [raw.kitchenLocation] : []),
    preparationTimeMins: raw.preparationTimeMins ?? 0,
    soupOptions: Array.isArray(raw.soupOptions)
      ? raw.soupOptions.map((s: any) => ({ id: s.id, name: s.name }))
      : [],
    pickupEnabled: raw.pickupEnabled === true,
    pickupInstructions: raw.pickupInstructions ?? null,
    pickupOpensAt: raw.pickupOpensAt ?? null,
    pickupClosesAt: raw.pickupClosesAt ?? null
  };
}

// Normalize a backend menu item (MenuItemDto) into the client MenuItem shape
export function mapMenuItem(raw: any, vendorId?: string): MenuItem {
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description || '',
    priceKobo: raw.priceKobo,
    imageUrl: firstNonEmptyString(
      raw.imageUrl,
      raw.image_url,
      raw.photoUrl,
      raw.photo_url,
      raw.thumbnailUrl,
      raw.thumbnail_url,
      raw.pictureUrl,
      raw.picture_url
    ),
    category: raw.categoryName || raw.category || 'General',
    availableQuantity: raw.remainingQuantity ?? raw.availableQuantity ?? 0,
    vendorId: raw.vendorId ?? vendorId ?? '',
    requiresSoup: raw.requiresSoup === true
  };
}

export const MealDirectProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Offline State
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [lastSyncTime, setLastSyncTime] = useState<string>(() => new Date().toLocaleTimeString());

  // Routing State
  const [router, setRouter] = useState<RouterState>(parseLocation());

  // Password-reset landing state. Captured once from the URL hash on mount (see
  // parsePasswordRecovery) so the reset token never lingers in the address bar.
  const [passwordRecovery, setPasswordRecovery] = useState<
    { mode: 'reset' } | { mode: 'error'; message: string } | null
  >(() => {
    const parsed = parsePasswordRecovery();
    if (!parsed) return null;
    return 'token' in parsed
      ? { mode: 'reset' }
      : { mode: 'error', message: parsed.error || 'This reset link is invalid or has expired.' };
  });
  // Hold the recovery token in a ref (not state/localStorage) so it stays out of
  // the URL and persisted storage; it's single-use for the update-password call.
  const recoveryTokenRef = React.useRef<string | null>(null);
  useEffect(() => {
    const parsed = parsePasswordRecovery();
    if (parsed && 'token' in parsed) recoveryTokenRef.current = parsed.token;
    // Strip the token/error from the address bar so a refresh or shoulder-surf
    // can't reuse it, and the router falls back to a clean state.
    if (parsed) window.history.replaceState(null, '', '/');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Global Context state: Selection overrides
  // Default to today (same-day ordering). Use the LOCAL calendar date, not the UTC
  // date from toISOString(), so it doesn't read as "yesterday" in the early hours
  // for users ahead of UTC (e.g. WAT, UTC+1).
  const [currentDate, setCurrentDate] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [currentSlotId, setCurrentSlotId] = useState<string>('slot_12'); // Defaults to Lunch
  const [currentLocationId, setCurrentLocationId] = useState<string>('');

  // Persisted Database State
  const [token, setToken] = useState<string | null>(null);

  const [user, setUser] = useState<UserProfile | null>(() => {
    const saved = localStorage.getItem('md_user');
    if (saved) return stripEphemeralUserProfileFields(JSON.parse(saved));
    return null;
  });

  // One-time migration: drop any pre-FCM native PushSubscription token so it is
  // never sent to the backend (it would 404 and wedge disable) and doesn't make
  // the UI show push as "enabled". User can re-enable to mint a real FCM token.
  useEffect(() => {
    const stored = localStorage.getItem('md_device_token');
    if (isLegacyPushSubscriptionToken(stored)) {
      localStorage.removeItem('md_device_token');
      void unsubscribeLegacyNativePush();
    }
  }, []);

  useEffect(() => {
    apiRequest('/me', 'GET')
      .then((meProfile) => {
        if (meProfile) {
          setUser(mapMeSession(meProfile));
          setToken('cookie-session');
        }
      })
      .catch((err) => {
        console.warn('No active cookie session:', err);
        setToken(null);
        setUser(null);
        localStorage.removeItem('md_user');
      });
  }, []);

  useEffect(() => {
    if (user) {
      localStorage.setItem('md_user', JSON.stringify(stripEphemeralUserProfileFields(user)));
      setMonitoringUser({ id: user.id, email: user.email });
    } else {
      localStorage.removeItem('md_user');
      setMonitoringUser(null);
    }
  }, [user]);

  const [onboardingData, setOnboardingData] = useState<{ phone: string; campusId: string; locationId: string } | null>(() => {
    const saved = localStorage.getItem('md_onboarding_temp');
    return saved ? JSON.parse(saved) : null;
  });

  const [cart, setCart] = useState<Cart | null>(() => {
    const saved = localStorage.getItem('md_cart');
    return saved ? JSON.parse(saved) : null;
  });

  const [orders, setOrders] = useState<Order[]>(() => {
    const saved = localStorage.getItem('md_orders');
    return saved ? JSON.parse(saved) : [];
  });

  const [notifications, setNotifications] = useState<AppNotification[]>(() => {
    const saved = localStorage.getItem('md_notifications');
    return saved ? JSON.parse(saved) : [];
  });

  const [escalations, setEscalations] = useState<Escalation[]>(() => {
    const saved = localStorage.getItem('md_escalations');
    return saved ? JSON.parse(saved) : [];
  });

  const [reviews, setReviews] = useState<Review[]>(() => {
    const saved = localStorage.getItem('md_reviews');
    return saved ? JSON.parse(saved) : [];
  });

  const [menuItemReviews, setMenuItemReviews] = useState<MenuItemReview[]>(() => {
    const saved = localStorage.getItem('md_menu_item_reviews');
    return saved ? JSON.parse(saved) : [];
  });

  const [savedLocationIds, setSavedLocationIds] = useState<string[]>(() => {
    const saved = localStorage.getItem('md_saved_location_ids');
    return saved ? JSON.parse(saved) : [];
  });

  const [favoriteItemIds, setFavoriteItemIds] = useState<string[]>(() => {
    const saved = localStorage.getItem('md_favorite_item_ids');
    return saved ? JSON.parse(saved) : [];
  });

  const [activeInAppAlert, setActiveInAppAlert] = useState<{ id: string; orderId: string; orderNumber: string; title: string; message: string; timestamp: string } | null>(null);
  const dismissInAppAlert = () => setActiveInAppAlert(null);

  // Referral state: the user's own code/referred-count, and any code captured from
  // the invite link they arrived on (persisted so it survives the signup round-trip).
  const [referral, setReferral] = useState<MyReferral | null>(null);
  const [pendingReferralCode, setPendingReferralCode] = useState<string | null>(
    () => readReferralFromUrl() || localStorage.getItem(PENDING_REFERRAL_KEY)
  );

  // Persist an invite code from a `?ref=` link on first load so it's still available
  // after the user signs up / confirms email and lands in onboarding.
  useEffect(() => {
    const fromUrl = readReferralFromUrl();
    if (fromUrl) {
      localStorage.setItem(PENDING_REFERRAL_KEY, fromUrl);
      setPendingReferralCode(fromUrl);
    }
  }, []);

  // Sync state with storage
  useEffect(() => {
    localStorage.setItem('md_user', user ? JSON.stringify(user) : '');
    localStorage.setItem('md_cart', cart ? JSON.stringify(cart) : '');
    localStorage.setItem('md_orders', JSON.stringify(orders));
    localStorage.setItem('md_notifications', JSON.stringify(notifications));
    localStorage.setItem('md_escalations', JSON.stringify(escalations));
    localStorage.setItem('md_reviews', JSON.stringify(reviews));
    localStorage.setItem('md_menu_item_reviews', JSON.stringify(menuItemReviews));
    localStorage.setItem('md_saved_location_ids', JSON.stringify(savedLocationIds));
    localStorage.setItem('md_favorite_item_ids', JSON.stringify(favoriteItemIds));
  }, [user, cart, orders, notifications, escalations, reviews, menuItemReviews, savedLocationIds, favoriteItemIds]);

  // A cart persisted in localStorage keeps the delivery date from when items were
  // added. Re-opening the app the next day leaves a past date that silently fails the
  // server quote and blocks checkout. Bump any stale date up to today on mount.
  useEffect(() => {
    if (!cart) return;
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (cart.deliveryDate && cart.deliveryDate < today) {
      setCart(prev => (prev ? { ...prev, deliveryDate: today } : prev));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resume a Paystack checkout on return. payOrder() stashes the pending order id
  // before redirecting out to Paystack; when the user comes back to the app we send
  // them to the payment-status screen, whose poll triggers the backend's active
  // verify (so a paid order stops showing "pending" even when no webhook reached us).
  useEffect(() => {
    if (!user?.id) return;
    const raw = localStorage.getItem(PENDING_CHECKOUT_KEY);
    if (!raw) return;
    localStorage.removeItem(PENDING_CHECKOUT_KEY);
    try {
      const pending = JSON.parse(raw) as { orderId?: string };
      if (pending?.orderId && !parseLocation().path.startsWith('/payment/status/')) {
        navigateTo(`/payment/status/${pending.orderId}`);
      }
    } catch {
      /* corrupt entry — already cleared */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Synchronize orders, profile, notifications with backend session
  useEffect(() => {
    if (!isOnline || !user?.id) return;

    const pullServerSync = async () => {
      try {
        const profile = await apiRequest('/me', 'GET');
        if (profile) {
          setUser(prev => prev ? { ...prev, ...mapMeSession(profile) } : mapMeSession(profile));
        }

        const serverOrders = await apiRequest('/orders', 'GET');
        if (serverOrders && Array.isArray(serverOrders)) {
          setOrders(prev => mergeServerOrders(prev, serverOrders));
        }

        const serverNotifs = await apiRequest('/notifications', 'GET');
        if (serverNotifs && Array.isArray(serverNotifs)) {
          setNotifications(serverNotifs.map(mapNotification));
        }
      } catch (e) {
        console.warn('Silent live-reconciliation pull warning:', e);
      }
    };

    pullServerSync();
  }, [isOnline, user?.id]);

  // Silently refresh the FCM token on login for browsers that already enabled
  // push (permission granted + token previously registered). FCM tokens rotate,
  // so without this a device goes stale until the user re-toggles in Profile.
  // Never prompts: guarded on an existing grant.
  useEffect(() => {
    if (!user?.id) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (!localStorage.getItem('md_device_token')) return;
    registerDeviceToken({ silent: true }).catch((e) => {
      console.warn('Silent device-token refresh failed:', e);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const toggleSaveLocation = (locationId: string) => {
    triggerVibration(VIBE_PATTERNS.MEDIUM);
    setSavedLocationIds(prev => {
      const isSaved = prev.includes(locationId);
      let next: string[];
      if (isSaved) {
        next = prev.filter(id => id !== locationId);
        addNotification('Location Unpinned 📍', 'The building has been unpinned from your rapid checkout shortcuts.', 'general');
      } else {
        next = [...prev, locationId];
        addNotification('Location Pinned! 📍', 'The building has been pinned for fast checkout shortcuts!', 'general');
      }
      return next;
    });
  };

  const toggleFavoriteItem = (itemId: string) => {
    triggerVibration(VIBE_PATTERNS.MEDIUM);
    setFavoriteItemIds(prev => {
      const isFav = prev.includes(itemId);
      let next: string[];
      if (isFav) {
        next = prev.filter(id => id !== itemId);
        addNotification('Removed from Favorites ❤️', 'The dish was removed from your favorites list.', 'general');
      } else {
        next = [...prev, itemId];
        addNotification('Added to Favorites ❤️', 'The dish was successfully saved to your favorites tab.', 'general');
      }
      return next;
    });
  };

  // Real connectivity tracking via the browser's network status
  useEffect(() => {
    setIsOnline(navigator.onLine);
    const goOnline = () => {
      setIsOnline(true);
      setLastSyncTime(new Date().toLocaleTimeString());
    };
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // Sync Routing
  useEffect(() => {
    const handlePopState = () => {
      setRouter(parseLocation());
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigateTo = (pathPattern: string) => {
    window.location.hash = pathPattern;
    setRouter(parseLocation());
  };

  const goBack = () => {
    window.history.back();
  };

  // Sync date updates
  const setCurrentDateTimeLocation = (date: string, slotId: string, locationId: string) => {
    setCurrentDate(date);
    setCurrentSlotId(slotId);
    setCurrentLocationId(locationId);
    if (cart) {
      setCart({
        ...cart,
        deliveryDate: date,
        deliverySlotId: slotId,
        deliveryLocationId: locationId
      });
    }
  };

  // Catalog Global State
  const [campuses, setCampuses] = useState<Campus[]>([]);
  const [locations, setLocations] = useState<PresetLocation[]>([]);
  const [deliverySlots, setDeliverySlots] = useState<DeliverySlot[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);

  // Function to load catalog
  const loadGlobalCatalog = async () => {
    try {
      if (!token) return;
      // Campuses the user actually belongs to (avoids 403 "you do not belong to this campus")
      const [campList, memberships] = await Promise.all([
        apiRequest('/campuses', 'GET').catch(() => []),
        apiRequest('/me/campuses', 'GET').catch(() => [])
      ]);
      setCampuses(campList || []);

      const membershipCampusId = Array.isArray(memberships) ? memberships[0]?.campusId : undefined;
      const cId = user?.campusId || membershipCampusId || campList?.[0]?.id;

      if (cId) {

        const [slotsList, locs] = await Promise.all([
          apiRequest(`/campuses/${cId}/delivery-slots`, 'GET').catch(() => []),
          // Guard: a locations failure must not reject the whole Promise.all and
          // abort catalog loading before vendors/menus are ever set.
          apiRequest(`/campuses/${cId}/locations`, 'GET').catch(() => [])
        ]);
        const mappedSlots = Array.isArray(slotsList) ? slotsList.map(mapSlot) : [];
        setDeliverySlots(mappedSlots);
        setLocations(Array.isArray(locs) ? locs.map(mapLocation) : []);

        // Replace the legacy non-UUID default slot with a real one. Prefer the first
        // slot still OPEN for today — defaulting to mappedSlots[0] (earliest, often
        // already closed) makes vendor menus load against a past slot and come back
        // empty ("blank" menu). Fall back to the first slot if none are open.
        if (mappedSlots.length) {
          const firstOpen = mappedSlots.find(s => isSlotAvailable(s.time, currentDate));
          setCurrentSlotId(prev => (mappedSlots.some(s => s.id === prev) ? prev : (firstOpen?.id || mappedSlots[0].id)));
        }

        const vends = await publicCatalogRequest(`/catalog/vendors?campusId=${encodeURIComponent(cId)}`);
        const vendorList: Vendor[] = Array.isArray(vends)
          ? vends.filter(isVendorPubliclyVisible).map(mapVendor)
          : [];
        setVendors(vendorList);

        // Aggregate menus across vendors so cart/checkout pricing + validation resolve.
        // Tag each item with its vendor id so favorites/most-ordered can resolve the vendor.
        // Stock (remainingQuantity) is per delivery date + slot, so pass the selected
        // date/slot — otherwise the backend returns 0 remaining and items look "sold out".
        const effSlotId = mappedSlots.some(s => s.id === currentSlotId)
          ? currentSlotId
          : (mappedSlots.find(s => isSlotAvailable(s.time, currentDate))?.id || mappedSlots[0]?.id);
        const menuParams = new URLSearchParams();
        if (currentDate) menuParams.set('date', currentDate);
        if (effSlotId) menuParams.set('slotId', effSlotId);
        const menuQs = menuParams.toString() ? `?${menuParams.toString()}` : '';
        const menusNested = await Promise.all(
          vendorList.map(async v => {
            const items = await publicCatalogRequest(`/catalog/vendors/${encodeURIComponent(v.id)}/menu${menuQs}`).catch(() => []);
            return Array.isArray(items) ? items.map((it: any) => mapMenuItem(it, v.id)) : [];
          })
        );
        const allItems = menusNested.flat();
        const deduped = Array.from(new Map(allItems.map(it => [it.id, it])).values());
        setMenuItems(deduped);
      }
    } catch (err) {
      console.warn("Failed to load global catalog:", err);
    }
  };

  // Function to load user specific resources (orders, notifications)
  const loadUserResources = async () => {
    if (!token) return;
    try {
      const [remoteOrders, remoteNotifications] = await Promise.all([
        apiRequest('/orders', 'GET'),
        apiRequest('/notifications', 'GET')
      ]);
      if (Array.isArray(remoteOrders)) setOrders(prev => mergeServerOrders(prev, remoteOrders));
      if (Array.isArray(remoteNotifications)) setNotifications(remoteNotifications.map(mapNotification));
    } catch (err) {
      console.warn("Failed to load user resources remotely:", err);
    }
  };

  useEffect(() => {
    if (user && token) {
      loadGlobalCatalog();
      loadUserResources();
      
      const interval = setInterval(() => {
        loadUserResources();
      }, 15000); 

      return () => clearInterval(interval);
    }
  }, [user, token]);

  // Auth Functions
  const signIn = async (email: string, password: string) => {
    try {
      const data = await authRequest('/customer/login', 'POST', { email, password });
      if (data?.user) {
        setToken('cookie-session');
        setUser(mapMeSession(data.user));
        setLastSyncTime(new Date().toLocaleTimeString());
        
        const meProfile = await apiRequest('/me', 'GET').catch(() => data.user);
        if (meProfile) {
          setUser(mapMeSession(meProfile));
        }

        // Return to the page the user was on before logging out (if any & safe),
        // otherwise land on home.
        const returnPath = localStorage.getItem(RETURN_PATH_KEY);
        localStorage.removeItem(RETURN_PATH_KEY);
        navigateTo(returnPath && isRestorablePath(returnPath) ? returnPath : '/home');
      } else {
        throw new Error('Invalid response from server');
      }
    } catch (err: any) {
      console.error(err);
      // Unconfirmed-email sign-ins are routed to the "check your email" prompt by
      // the caller (via isEmailUnconfirmedError on the message) — keep it intact.
      if (isEmailUnconfirmedError(err?.message)) throw err;
      // 401 = wrong email/password; 403 = valid credentials but the account isn't
      // allowed on this portal — show the server's message verbatim. Keep distinct.
      if (err?.status === 401) throw new Error('Invalid email or password.');
      throw err;
    }
  };

  const signUp = async (email: string, password: string): Promise<{ needsConfirmation: boolean }> => {
    try {
      const signupResponse = await authRequest('/customer/signup', 'POST', { email, password });
      // The account exists now, whatever happens with the follow-up sign-in.
      trackFunnel('signup_completed');
      // Some auth providers create the account successfully but require email
      // verification before login; their signup response may state this without
      // returning the same error text that login uses.
      if (/verif|confirm/i.test(signupResponse?.message || '')) {
        return { needsConfirmation: true };
      }
    } catch (err: any) {
      console.error(err);
      // Some backends respond to signup itself with an "email confirmation sent"
      // signal rather than a session — treat that as pending confirmation.
      if (isEmailUnconfirmedError(err?.message)) {
        return { needsConfirmation: true };
      }
      throw new Error(err.message || 'Error creating account');
    }

    // Try to establish a session. When the project requires email confirmation,
    // login fails with an "email not confirmed" error until the user clicks the
    // link — surface that as a pending-confirmation signal, not an error.
    try {
      await signIn(email, password);
      addNotification('Registration Successful 🎉', 'Welcome to Meal Direct! Please complete your delivery profile.', 'general');
      return { needsConfirmation: false };
    } catch (loginErr: any) {
      // Signup itself has already accepted the credentials and created the
      // account. A 401 on the immediate login is therefore commonly the
      // provider's email-verification gate, and should lead to the confirmation
      // instructions instead of the misleading "Invalid email or password".
      if (isEmailUnconfirmedError(loginErr?.message) || loginErr?.status === 401) {
        return { needsConfirmation: true };
      }
      throw loginErr;
    }
  };

  // Forgot-password: ask the backend to email a Supabase reset link. The backend
  // is non-enumerating (always 200s whether or not the account exists), so a
  // resolved promise just means "if that email has an account, a link is on its way".
  const requestPasswordReset = async (email: string) => {
    try {
      await authRequest('/password-reset', 'POST', { email, portal: 'customer' });
    } catch (err: any) {
      console.error(err);
      throw new Error(err.message || 'Could not send reset email. Please try again.');
    }
  };

  // Complete a password reset: send the recovery token captured from /auth/callback
  // plus the new password to the backend, which validates the token and sets it.
  const updatePassword = async (newPassword: string) => {
    const token = recoveryTokenRef.current;
    if (!token) {
      throw new Error('Your reset link is invalid or has expired. Please request a new one.');
    }
    try {
      await authRequest('/update-password', 'POST', { accessToken: token, password: newPassword });
      // Token is single-use; drop it so it can't be replayed.
      recoveryTokenRef.current = null;
    } catch (err: any) {
      if (err?.status === 401) {
        throw new Error('Your reset link is invalid or has expired. Please request a new one.');
      }
      throw new Error(err.message || 'Could not update your password. Please try again.');
    }
  };

  // Leave the reset flow and return to the sign-in screen (user is unauthenticated).
  const exitPasswordRecovery = () => {
    recoveryTokenRef.current = null;
    setPasswordRecovery(null);
    navigateTo('/');
  };

  // Re-send the email-confirmation link for an account that signed up but hasn't
  // clicked through yet. Non-enumerating like password-reset (backend always 200s).
  const resendConfirmation = async (email: string) => {
    try {
      await authRequest('/resend-confirmation', 'POST', { email, portal: 'customer' });
    } catch (err: any) {
      console.error(err);
      throw new Error(err.message || 'Could not resend the confirmation email. Please try again.');
    }
  };

  const completeOnboarding = async (fullName: string, phone: string, campusId: string, locationId: string) => {
    if (!user) return;

    await apiRequest('/me/complete-onboarding', 'POST', {
      defaultCampusId: campusId,
      defaultLocationId: locationId,
      phoneNumber: phone
    });

    if (fullName) {
      await apiRequest('/me', 'PATCH', { displayName: fullName });
    }

    const session = await apiRequest('/me', 'GET').catch(() => null);
    const updatedUser = session
      ? mapMeSession(session)
      : { ...user, fullName, phone, campusId, defaultLocationId: locationId, isOnboarded: true };
    setUser(updatedUser);
    setCurrentLocationId(locationId);
    navigateTo('/home');

    addNotification(
      'You are all set 🎓',
      `Welcome${fullName ? ', ' + fullName.split(' ')[0] : ''}! Your default delivery location is saved.`,
      'general'
    );
  };

  const updateProfile = async (fullName: string, phone: string, campusId: string, defaultLocationId: string) => {
    if (!user) return;

    await apiRequest('/me', 'PATCH', {
      displayName: fullName,
      phoneNumber: phone
    });

    await apiRequest('/me/default-location', 'PUT', {
      campusId,
      locationId: defaultLocationId
    });

    const session = await apiRequest('/me', 'GET').catch(() => null);
    setUser(session ? mapMeSession(session) : {
      ...user,
      fullName,
      phone,
      campusId,
      defaultLocationId,
      isOnboarded: true
    });
    setCurrentLocationId(defaultLocationId);

    addNotification('Profile Saved Successfully', 'Your contact phone number and preset dispatch terminal were updated.', 'general');
  };

  const uploadAvatar = async (file: File): Promise<void> => {
    const updatedUser = await uploadProfileAvatar(file);
    setUser(prev => ({ ...(prev || updatedUser), ...updatedUser }));
    addNotification('Profile Photo Updated', 'Your profile avatar was updated.', 'general');
  };

  const signOut = () => {
    // Remember the current page so re-login returns the user here.
    saveReturnPath();

    if (user?.id) {
      authRequest('/logout', 'POST').catch(console.error);
    }

    localStorage.removeItem('md_orders');
    localStorage.removeItem('md_cart');
    localStorage.removeItem('md_notifications');
    localStorage.removeItem('md_escalations');
    localStorage.removeItem('md_reviews');
    localStorage.removeItem('md_onboarding_temp');
    localStorage.removeItem('md_user');
    // Per-account data that must not leak to the next account on a shared device.
    localStorage.removeItem('md_favorite_item_ids');
    localStorage.removeItem('md_saved_location_ids');
    localStorage.removeItem('md_menu_item_reviews');
    localStorage.removeItem('md_device_token');
    localStorage.removeItem('md_checkout_cart_backup');

    setUser(null);
    setToken(null);
    setCart(null);
    setOrders([]);
    setNotifications([]);
    setOnboardingData(null);
    setFavoriteItemIds([]);
    setSavedLocationIds([]);
    setMenuItemReviews([]);
    navigateTo('/');
  };

  // Forced logout when token refresh fails (dispatched from apiRequest).
  // Clears local state only — no backend call, to avoid a 401 → logout loop.
  useEffect(() => {
    const onForcedLogout = () => {
      // Remember the current page so re-login returns the user here.
      saveReturnPath();
      localStorage.removeItem('md_user');
      localStorage.removeItem('md_favorite_item_ids');
      localStorage.removeItem('md_saved_location_ids');
      localStorage.removeItem('md_menu_item_reviews');
      localStorage.removeItem('md_device_token');
      localStorage.removeItem('md_checkout_cart_backup');
      setUser(null);
      setToken(null);
      setCart(null);
      setOrders([]);
      setNotifications([]);
      setOnboardingData(null);
      setFavoriteItemIds([]);
      setSavedLocationIds([]);
      setMenuItemReviews([]);
      navigateTo('/');
    };
    window.addEventListener('md:logout', onForcedLogout);
    return () => window.removeEventListener('md:logout', onForcedLogout);
  }, []);

  // Cart operations
  const addToCart = (vendorId: string, newItem: CartItem) => {
    triggerVibration(VIBE_PATTERNS.TICK);
    // Validate Single-Vendor cart rule
    if (cart && cart.vendorId !== vendorId) {
      // Prompt modal confirmation is required, but we enforce this check on the menu Page as well
      // For hard reset, override cart:
      setCart({
        vendorId,
        items: [newItem],
        deliverySlotId: currentSlotId,
        deliveryDate: currentDate,
        // No location pre-selected: the user picks their drop-off explicitly at the cart.
      deliveryLocationId: ''
      });
      return;
    }

    const currentItems = cart ? [...cart.items] : [];
    const existingIndex = currentItems.findIndex(it => it.menuItemId === newItem.menuItemId);

    if (existingIndex >= 0) {
      currentItems[existingIndex] = {
        ...currentItems[existingIndex],
        quantity: currentItems[existingIndex].quantity + newItem.quantity
      };
    } else {
      currentItems.push({ ...newItem });
    }

    setCart({
      vendorId,
      items: currentItems,
      deliverySlotId: currentSlotId,
      deliveryDate: currentDate,
      // No location pre-selected: the user picks their drop-off explicitly at the cart.
      deliveryLocationId: ''
    });

    addNotification(
      'Added to cart 🛍️',
      `Item added to your cart.`,
      'general'
    );
  };

  // Add several items in a single state update. Calling addToCart in a loop would
  // read the same stale `cart` closure for each call and clobber earlier adds, so
  // batch merges here happen against one base and commit with a single setCart.
  const addItemsToCart = (vendorId: string, newItems: CartItem[]) => {
    if (!newItems.length) return;
    triggerVibration(VIBE_PATTERNS.TICK);
    // Single-vendor rule: switching vendor replaces the existing cart.
    const items = cart && cart.vendorId === vendorId ? [...cart.items] : [];
    for (const newItem of newItems) {
      const existingIndex = items.findIndex(it => it.menuItemId === newItem.menuItemId);
      if (existingIndex >= 0) {
        items[existingIndex] = {
          ...items[existingIndex],
          quantity: items[existingIndex].quantity + newItem.quantity
        };
      } else {
        items.push({ ...newItem });
      }
    }

    setCart({
      vendorId,
      items,
      deliverySlotId: currentSlotId,
      deliveryDate: currentDate,
      // No location pre-selected: the user picks their drop-off explicitly at the cart.
      deliveryLocationId: ''
    });

    addNotification(
      'Added to cart 🛍️',
      `${newItems.length} item${newItems.length > 1 ? 's' : ''} added to your cart.`,
      'general'
    );
  };

  const updateCartItemQuantity = (menuItemId: string, quantity: number) => {
    if (!cart) return;
    triggerVibration(VIBE_PATTERNS.TICK);
    let currentItems = [...cart.items];
    if (quantity <= 0) {
      currentItems = currentItems.filter(it => it.menuItemId !== menuItemId);
    } else {
      const idx = currentItems.findIndex(it => it.menuItemId === menuItemId);
      if (idx >= 0) {
        currentItems[idx] = { ...currentItems[idx], quantity: Math.min(99, quantity) };
      }
    }

    if (currentItems.length === 0) {
      setCart(null);
    } else {
      setCart({ ...cart, items: currentItems });
    }
  };

  const removeFromCart = (menuItemId: string) => {
    if (!cart) return;
    triggerVibration(VIBE_PATTERNS.TICK);
    const currentItems = cart.items.filter(it => it.menuItemId !== menuItemId);
    if (currentItems.length === 0) {
      setCart(null);
    } else {
      setCart({ ...cart, items: currentItems });
    }
  };

  const clearCart = () => {
    triggerVibration(VIBE_PATTERNS.TICK);
    setCart(null);
  };

  // Restore the cart snapshot stashed by payOrder before the Paystack redirect, so a
  // cancelled/failed payment lands the user back on their populated cart. One-shot:
  // clears the backup once consumed.
  const restoreCheckoutCart = (): boolean => {
    const raw = localStorage.getItem('md_checkout_cart_backup');
    if (!raw) return false;
    try {
      const restored = JSON.parse(raw) as Cart;
      if (!restored?.items?.length) return false;
      setCart(restored);
      localStorage.removeItem('md_checkout_cart_backup');
      return true;
    } catch {
      localStorage.removeItem('md_checkout_cart_backup');
      return false;
    }
  };

  const clearCheckoutCartBackup = () => {
    localStorage.removeItem('md_checkout_cart_backup');
  };

  const setCartDateTimeLocation = (date: string, slotId: string, locationId: string) => {
    if (!cart) return;
    setCart({
      ...cart,
      deliveryDate: date,
      deliverySlotId: slotId,
      deliveryLocationId: locationId
    });
  };

  // Switch between delivery and pickup. Pickup needs no location, room number or point
  // surcharge, so the delivery-only selections are left as-is (restored if they switch back).
  const setCartFulfillmentType = (type: 'delivery' | 'pickup') => {
    if (!cart) return;
    setCart({ ...cart, fulfillmentType: type });
  };

  const getCartQuote = (): OrderQuote => {
    if (!cart) {
      return { subtotalKobo: 0, deliveryFeeKobo: 20000, totalKobo: 20000, itemCount: 0, isValid: false, errors: ['Cart is empty'] };
    }

    let subtotalKobo = 0;
    let itemCount = 0;
    const errors: string[] = [];

    cart.items.forEach(cItem => {
      const dbItem = menuItems.find(it => it.id === cItem.menuItemId);
      // Fall back to the add-time snapshot when the live catalog doesn't carry the
      // item (slot/date-scoped menu can return empty). Otherwise the row was silently
      // dropped and the whole cart looked empty with a ₦0 subtotal.
      const priceKobo = dbItem?.priceKobo ?? cItem.priceKobo;
      if (priceKobo !== undefined) {
        subtotalKobo += priceKobo * cItem.quantity;
        itemCount += cItem.quantity;
      } else {
        errors.push(`Item code '${cItem.menuItemId}' could not be validated.`);
      }
    });

    // Pickup orders pay no delivery fee; otherwise the flat ₦200 estimate (server quote is authoritative).
    const deliveryFeeKobo = cart.fulfillmentType === 'pickup' ? 0 : 20000;
    const totalKobo = subtotalKobo + deliveryFeeKobo;

    return {
      subtotalKobo,
      deliveryFeeKobo,
      totalKobo,
      itemCount,
      isValid: errors.length === 0,
      errors
    };
  };

  // Shared payload builder for quote + order create (single source of truth).
  // Backend uses strict whitelist validation: menuItemId/quantity per item plus an
  // optional soupOptionId (required for wraps/soup items), a real slot UUID, and no
  // specialInstructions/spoonsCount. Keep this minimal.
  const buildOrderPayload = (_specialInstructions?: string, promotionCode?: string, acceptLargeOrderSurcharge?: boolean, roomNumber?: string, opts?: OrderOptions) => {
    if (!cart || !user) throw new Error('Cannot build order: cart or user missing.');

    // Resolve a valid delivery-slot UUID (the legacy default "slot_12" is not a UUID)
    const requestedSlot = cart.deliverySlotId || currentSlotId;
    const slotId = deliverySlots.some(s => s.id === requestedSlot)
      ? requestedSlot
      : (deliverySlots[0]?.id || requestedSlot);

    const payload: any = {
      campusId: user.campusId || campuses[0]?.id || '',
      vendorId: cart.vendorId,
      serviceDate: cart.deliveryDate || currentDate,
      deliverySlotId: slotId,
      locationId: cart.deliveryLocationId || '',
      items: cart.items.map(it => ({
        menuItemId: it.menuItemId,
        quantity: it.quantity,
        ...(it.soupOptionId ? { soupOptionId: it.soupOptionId } : {})
      }))
    };
    if (promotionCode) payload.promotionCode = promotionCode.trim();
    const isPickup = cart.fulfillmentType === 'pickup';
    if (isPickup) {
      // Pickup: no delivery location, room or point surcharge.
      payload.fulfillmentType = 'pickup';
      delete payload.locationId;
    } else if (roomNumber?.trim()) {
      payload.roomNumber = roomNumber.trim();
    }
    // Only sent on order create (not quote). Signals the user accepted the
    // large-order surcharge when the total exceeds the ₦2,490 standard cap.
    if (acceptLargeOrderSurcharge) payload.acceptLargeOrderSurcharge = true;
    // v2 fee model: deliver-to-point surcharge opt-in.
    if (opts?.pointDelivery && !isPickup) payload.pointDelivery = true;
    // v2 wallet: 'wallet' debits balance and returns an already-paid order;
    // 'paystack' (default) returns a pending-payment order + checkout link.
    if (opts?.paymentMethod) payload.paymentMethod = opts.paymentMethod;
    return payload;
  };

  // Authoritative server-side quote (does NOT mutate cart/orders).
  // Pass a promotionCode so the backend applies + returns discountKobo.
  // Pass paymentMethod: wallet orders carry no large-order surcharge, so the quote differs.
  const fetchOrderQuote = async (promotionCode?: string, paymentMethod?: PaymentMethod): Promise<ServerQuote | null> => {
    if (!cart || !user) return null;
    try {
      const q = await apiRequest(
        '/orders/quote',
        'POST',
        buildOrderPayload(undefined, promotionCode, undefined, undefined, paymentMethod ? { paymentMethod } : undefined)
      );
      return q as ServerQuote;
    } catch (e) {
      console.warn('Server quote unavailable, using local estimate:', e);
      return null;
    }
  };

  // Instant promo-code feedback. Authoritative discount is applied via the quote/order
  // (which carries promotionCode); this is a UX preview only and is non-fatal on error.
  const validatePromo = async (
    code: string
  ): Promise<{ valid: boolean; discountKobo: number; message?: string }> => {
    if (!cart || !user) return { valid: false, discountKobo: 0, message: 'Add items to your cart first.' };
    try {
      // Backend contract (ValidatePromotionDto) is exactly { code, subtotalKobo }; it rejects
      // any other property with "property X should not exist".
      const res = await apiRequest('/promotions/validate', 'POST', {
        code: code.trim(),
        subtotalKobo: getCartQuote().subtotalKobo
      });
      const discountKobo = res?.discountKobo ?? res?.amountKobo ?? res?.discount ?? 0;
      const valid = res?.valid !== false; // treat presence/no-error as valid
      return { valid, discountKobo, message: res?.message };
    } catch (e: any) {
      return { valid: false, discountKobo: 0, message: e?.message || 'Invalid or expired promo code.' };
    }
  };

  // Orders Actions
  const createOrder = async (specialInstructions?: string, promotionCode?: string, acceptLargeOrderSurcharge?: boolean, roomNumber?: string, opts?: OrderOptions): Promise<Order> => {
    if (!cart || !user) throw new Error('Cannot create order: Pre-requisites not met.');

    const newOrder = await apiRequest('/orders', 'POST', buildOrderPayload(specialInstructions, promotionCode, acceptLargeOrderSurcharge, roomNumber, opts), null, {
      'Idempotency-Key': newIdempotencyKey()
    });
    // Wallet orders come back already paid — reflect that locally so the UI
    // skips the Paystack lane. Paystack orders stay pending_payment.
    const initialStatus = opts?.paymentMethod === 'wallet' ? 'paid' : 'pending_payment';

    // Create returns only { orderId }. Enrich from the local cart/quote so the order
    // id resolves and the local card isn't zeroed before the Paystack redirect; full
    // detail is refreshed from the backend on return.
    const quote = getCartQuote();
    const normalized = normalizeOrder({
      ...newOrder,
      id: newOrder.orderId ?? newOrder.id,
      orderStatus: initialStatus,
      vendorId: cart.vendorId,
      campusId: user.campusId || campuses[0]?.id || '',
      locationId: cart.fulfillmentType === 'pickup' ? null : (cart.deliveryLocationId || ''),
      fulfillmentType: cart.fulfillmentType === 'pickup' ? 'pickup' : 'delivery',
      pickupInstructions: vendors.find(v => v.id === cart.vendorId)?.pickupInstructions ?? null,
      deliverySlotId: cart.deliverySlotId || currentSlotId,
      serviceDate: cart.deliveryDate || currentDate,
      foodSubtotalKobo: quote.subtotalKobo,
      deliveryFeeKobo: quote.deliveryFeeKobo,
      totalKobo: quote.totalKobo,
      specialInstructions,
      roomNumber
    });
    // Backend refresh (refreshOrder) supplies the authoritative surcharge; local
    // estimate has none, so this stays 0 until the order re-syncs.
    setOrders(prev => [normalized, ...prev]);
    triggerVibration(VIBE_PATTERNS.MEDIUM);
    return normalized;
  };

  // Single consolidated checkout path: validate → create order → initialize payment.
  // This is the ONLY place the customer app turns a cart into a paid order, so there
  // is one payment-initiation flow (no duplicated create+pay logic across screens).
  // Guarded against concurrent invocation so a double-click can't create two orders.
  const checkoutAndPay = async (
    specialInstructions?: string,
    promotionCode?: string,
    acceptLargeOrderSurcharge?: boolean,
    roomNumber?: string,
    opts?: OrderOptions
  ): Promise<{ order: Order; authorizationUrl?: string; accessCode?: string }> => {
    if (checkoutInFlight) {
      throw new Error('A checkout is already in progress. Please wait a moment.');
    }
    if (!cart || cart.items.length === 0) {
      throw new Error('Your cart is empty. Add items before checking out.');
    }
    if (!user) {
      throw new Error('Please sign in again to continue to payment.');
    }
    if (!isOnline) {
      throw new Error('You appear to be offline. Reconnect to place your order.');
    }
    checkoutInFlight = true;
    try {
      const order = await createOrder(specialInstructions, promotionCode, acceptLargeOrderSurcharge, roomNumber, opts);
      // Wallet orders are already paid on creation — no Paystack initialization.
      if (opts?.paymentMethod === 'wallet') {
        triggerVibration(VIBE_PATTERNS.SUCCESS);
        return { order };
      }
      const launch = await payOrder(order.id);
      return { order, ...launch };
    } finally {
      checkoutInFlight = false;
    }
  };

  // --- v2 wallet ---
  // Balance, advisory limits, and the dedicated top-up account (null until
  // provisioned / while WALLET_DVA_ENABLED is off). Non-fatal on error.
  const getWallet = async (): Promise<Wallet | null> => {
    try {
      return (await apiRequest('/wallet', 'GET')) as Wallet;
    } catch (e) {
      console.warn('getWallet failed:', e);
      return null;
    }
  };

  // Latest wallet movements (newest first). First page only — enough for the
  // wallet screen; the backend keyset-paginates if we later add "load more".
  const getWalletLedger = async (): Promise<WalletLedgerEntry[]> => {
    try {
      const res = await apiRequest('/wallet/ledger', 'GET');
      return Array.isArray(res) ? (res as WalletLedgerEntry[]) : [];
    } catch (e) {
      console.warn('getWalletLedger failed:', e);
      return [];
    }
  };

  // Idempotently provision (or retry) the customer's dedicated bank account.
  const requestDedicatedAccount = async (): Promise<Wallet | null> => {
    await apiRequest('/wallet/dedicated-account', 'POST');
    return getWallet();
  };

  // --- WhatsApp ordering ---
  // Link status for this account. Null on error so the screen can show a retry state.
  const getWhatsAppLink = async (): Promise<WhatsAppLinkStatus | null> => {
    try {
      return (await apiRequest('/whatsapp/link', 'GET')) as WhatsAppLinkStatus;
    } catch (e) {
      console.warn('getWhatsAppLink failed:', e);
      return null;
    }
  };

  // Links the number that received the code. Throws the backend's message on a bad/expired code.
  const linkWhatsApp = async (code: string): Promise<WhatsAppLinkStatus> => {
    return (await apiRequest('/whatsapp/link', 'POST', {
      code: normalizeWhatsAppCode(code)
    })) as WhatsAppLinkStatus;
  };

  const unlinkWhatsApp = async (): Promise<void> => {
    await apiRequest('/whatsapp/link', 'DELETE');
  };

  // Fee breakdown for a top-up: the customer pays Paystack's fee on top so the
  // wallet receives the full amount. Non-fatal — null hides the breakdown.
  const quoteWalletTopup = async (
    amountKobo: number
  ): Promise<{ amountKobo: number; feeKobo: number; chargeKobo: number } | null> => {
    try {
      return await apiRequest(`/wallet/topup/quote?amountKobo=${amountKobo}`, 'GET');
    } catch (e) {
      console.warn('quoteWalletTopup failed:', e);
      return null;
    }
  };

  // Start a Paystack checkout that funds the wallet (card, bank transfer, USSD).
  // Works even while dedicated accounts are off. The balance is credited by the
  // backend webhook, so callers refresh the wallet after the popup succeeds.
  const startWalletTopup = async (
    amountKobo: number
  ): Promise<{ authorizationUrl: string; accessCode?: string; reference: string }> => {
    const res = await apiRequest('/wallet/topup', 'POST', { amountKobo });
    const authorizationUrl = res?.authorizationUrl || res?.authorization_url;
    if (!authorizationUrl) throw new Error('Could not start the top-up. Please try again.');
    return { authorizationUrl, accessCode: res?.accessCode || res?.access_code, reference: res?.reference };
  };

  // Initialize Paystack. Returns the inline-popup accessCode plus the hosted
  // authorization URL (redirect fallback). Does NOT mark the order paid — payment
  // truth comes from the backend webhook/active verify, surfaced via
  // fetchPaymentStatus / refreshOrder.
  const payOrder = async (orderId: string): Promise<{ authorizationUrl: string; accessCode?: string }> => {
    triggerVibration(VIBE_PATTERNS.SUCCESS);

    const initRes = await apiRequest(`/orders/${orderId}/payments/paystack/initialize`, 'POST', null, null, {
      'Idempotency-Key': newIdempotencyKey()
    });
    const url = initRes?.authorizationUrl || initRes?.authorization_url;
    if (!url) {
      throw new Error('Payment gateway did not return an authorization URL.');
    }
    const accessCode = initRes?.accessCode || initRes?.access_code;

    // Record the payment reference only (still PENDING_PAYMENT until confirmed)
    setOrders(prev =>
      prev.map(o => (o.id === orderId ? { ...o, paymentReference: initRes.reference } : o))
    );

    if (cart) {
      localStorage.setItem(PENDING_CHECKOUT_KEY, JSON.stringify({
        orderId,
        cart,
        authorizationUrl: url,
        createdAt: new Date().toISOString()
      }));
      // Separate, longer-lived snapshot: the PENDING_CHECKOUT_KEY above is consumed
      // (and removed) on the return-navigation effect, so keep our own copy to restore
      // the cart if the user cancels/fails payment instead of dropping them on empty.
      localStorage.setItem('md_checkout_cart_backup', JSON.stringify(cart));
      setCart(null);
    }

    return { authorizationUrl: url, ...(accessCode ? { accessCode } : {}) };
  };

  // Re-fetch a single order from the backend and merge into local state
  const refreshOrder = async (orderId: string): Promise<Order | null> => {
    try {
      const s = await apiRequest(`/orders/${orderId}`, 'GET');
      if (!s) return null;
      let updated: Order | null = null;
      setOrders(prev => {
        const existing = prev.find(o => o.id === orderId);
        const norm = normalizeOrder(s, existing);
        updated = norm;
        return prev.some(o => o.id === orderId)
          ? prev.map(o => (o.id === orderId ? norm : o))
          : [norm, ...prev];
      });
      return updated;
    } catch (e) {
      console.warn('refreshOrder failed:', e);
      return null;
    }
  };

  // Poll-friendly payment status check against the authoritative backend
  const fetchPaymentStatus = async (
    orderId: string
  ): Promise<PaymentStatusResult | null> => {
    try {
      const data = await apiRequest(`/orders/${orderId}/payment-status`, 'GET');
      if (!data) return null;
      return mapPaymentStatus(data);
    } catch (e) {
      console.warn('fetchPaymentStatus failed:', e);
      return null;
    }
  };

  const reorderOrder = (orderId: string) => {
    const targetOrder = orders.find(o => o.id === orderId);
    if (!targetOrder) return;

    const newItems: CartItem[] = targetOrder.items.map(it => ({
      menuItemId: it.menuItemId,
      quantity: it.quantity,
      name: it.name,
      priceKobo: it.priceKobo
    }));

    setCart({
      vendorId: targetOrder.vendorId,
      items: newItems,
      deliverySlotId: currentSlotId,
      deliveryDate: currentDate,
      // No location pre-selected: the user picks their drop-off explicitly at the cart.
      deliveryLocationId: ''
    });

    addNotification(
      'Order Reordered 🛍️',
      `Items from order ${targetOrder.orderNumber} have been placed in your cart.`,
      'general'
    );

    navigateTo('/cart');
  };

  // Pull the latest authoritative status from the backend.
  // (Replaces the former client-side status simulator — status now advances
  //  server-side via vendor/rider/admin actions and Paystack webhooks.)
  const progressOrderStatus = (orderId: string) => {
    refreshOrder(orderId);
  };

  // Escalation actions
  const createEscalation = async (
    orderId: string,
    category: Escalation['category'],
    description: string
  ) => {
    const created = await apiRequest(`/orders/${orderId}/escalations`, 'POST', {
      category,
      description
    });
    const escId = created?.id || 'esc_' + Math.floor(Math.random() * 1000000);
    const newEsc: Escalation = {
      id: escId,
      orderId,
      category,
      description,
      status: String(created?.status || '').toLowerCase() === 'resolved' ? 'RESOLVED' : 'PENDING',
      createdAt: created?.createdAt || created?.openedAt || new Date().toISOString()
    };

    setEscalations(prev => [newEsc, ...prev]);

    // Update order status indicator
    setOrders(prev =>
      prev.map(o => {
        if (o.id === orderId) {
          const timestamp = new Date().toISOString();
          return {
            ...o,
            status: 'ESCALATED',
            hasEscalation: true,
            statusHistory: [
              ...o.statusHistory,
              {
                status: 'ESCALATED',
                timestamp,
                title: 'Case Escalated to Helpdesk ⚠️',
                description: `Customer submitted investigation query regarding: ${category.replace(/_/g, ' ')}. Description: ${description}`
              }
            ]
          };
        }
        return o;
      })
    );

    await refreshOrder(orderId);

    addNotification(
      'Issue Reported ⚠️',
      'The support ticket has been logged with the helpdesk. We will investigate and respond shortly.',
      'support_update',
      orderId
    );
  };

  // Review actions
  const createReview = async (orderId: string, rating: number, comment: string) => {
    await apiRequest(`/orders/${orderId}/review`, 'POST', {
      vendorRating: rating,
      comment
    });

    const newRev: Review = {
      orderId,
      rating,
      comment,
      createdAt: new Date().toISOString()
    };
    setReviews(prev => [newRev, ...prev]);

    setOrders(prev =>
      prev.map(o => {
        if (o.id === orderId) {
          return { ...o, hasReview: true };
        }
        return o;
      })
    );

    addNotification('Review Logged ⭐', 'Thank you for grading the meal! Your feedback shapes launch vendor scorecards.', 'general', orderId);
  };

  const createMenuItemReview = (menuItemId: string, rating: number, comment: string, userName?: string) => {
    const newRev: MenuItemReview = {
      id: 'mr_' + Date.now(),
      menuItemId,
      rating,
      comment,
      userName: userName || user?.fullName || 'Anonymous Student',
      createdAt: new Date().toISOString()
    };
    setMenuItemReviews(prev => [newRev, ...prev]);
    addNotification('Meal Feedback Logged ⭐', 'Thank you for sharing your feedback on this single meal helper item!', 'general');
  };

  // Register this browser for web push via Firebase Cloud Messaging
  // (POST /v1/me/device-tokens with the FCM registration token).
  // Requires the FCM Web Push certificate key (VITE_VAPID_PUBLIC_KEY) + a service worker.
  // Non-fatal: returns false if unsupported/denied/unconfigured — polling stays the fallback.
  const registerDeviceToken = async (options?: { silent?: boolean }): Promise<boolean> => {
    try {
      if (!('serviceWorker' in navigator) || !('Notification' in window)) {
        return false;
      }
      const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;
      if (!vapidKey) {
        console.warn('VITE_VAPID_PUBLIC_KEY not set — web push disabled, using polling.');
        return false;
      }
      const messaging = await getMessagingIfSupported();
      if (!messaging) return false;

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return false;

      // Register the FCM background service worker ourselves so getToken uses it
      // (rather than the default it would fetch at the root scope).
      const swReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
      const token = await getToken(messaging, {
        vapidKey,
        serviceWorkerRegistration: swReg
      });
      if (!token) return false;

      await apiRequest('/me/device-tokens', 'POST', {
        token,
        platform: 'web'
      });
      localStorage.setItem('md_device_token', token);

      // The backend only sends pushes when notification_preferences.push_enabled
      // is true (defaults to false), so registering the token alone is not enough.
      await apiRequest('/notifications/preferences', 'PUT', { pushEnabled: true }).catch((e) => {
        console.warn('Could not enable push preference on backend:', e);
      });

      // Surface pushes that arrive while the app is in the foreground (the SW's
      // onBackgroundMessage only fires when backgrounded). Bind once per session.
      if (!fcmForegroundBound) {
        fcmForegroundBound = true;
        onMessage(messaging, (payload) => {
          const d = payload.data || {};
          const n = payload.notification || {};
          const title = n.title || d.title || 'Meal Direct';
          const body = n.body || d.body || d.message || '';
          // Persist to the in-app inbox…
          addNotification(title, body, 'general');
          // …and pop a transient toast so a focused user sees it immediately.
          window.dispatchEvent(new CustomEvent('md:toast', { detail: { title, body } }));
        });
      }

      if (!options?.silent) {
        addNotification('Notifications Enabled 🔔', 'You will now get push alerts for order updates.', 'general');
      }
      return true;
    } catch (e) {
      console.warn('Device token registration failed:', e);
      return false;
    }
  };

  const unregisterDeviceToken = async (): Promise<boolean> => {
    const token = localStorage.getItem('md_device_token');
    if (!token) return false;
    // Clear local state first so a stale/unknown token can never wedge disable:
    // the user's intent (stop push on this browser) is satisfied regardless of
    // what the backend says.
    localStorage.removeItem('md_device_token');

    // Invalidate the FCM token client-side so a later re-enable mints a fresh one.
    const messaging = await getMessagingIfSupported();
    if (messaging) await deleteToken(messaging).catch(() => {});

    if (isLegacyPushSubscriptionToken(token)) {
      // Pre-FCM native subscription: don't call the backend (the slash-laden
      // token 404s the DELETE route). Just tear down the browser subscription.
      await unsubscribeLegacyNativePush();
    } else {
      try {
        await apiRequest(`/me/device-tokens/${encodeURIComponent(token)}`, 'DELETE');
      } catch (e) {
        // 404 = backend already lacks it; any error here is non-fatal since we've
        // already disabled locally and a dead token just fails silently on send.
        console.warn('Backend device-token removal failed (cleared locally anyway):', e);
      }
    }
    addNotification('Notifications Disabled', 'Push alerts were disabled for this browser.', 'general');
    return true;
  };

  // Notification actions
  const addNotification = (title: string, message: string, type: AppNotification['type'], orderId?: string) => {
    const noti: AppNotification = {
      id: 'noti_' + Date.now() + Math.floor(Math.random() * 100),
      title,
      message,
      createdAt: new Date().toISOString(),
      read: false,
      type,
      orderId
    };
    setNotifications(prev => [noti, ...prev]);
  };

  const markNotificationRead = async (id: string) => {
    // Client-minted notifications (id 'noti_...') have no backend row — POSTing their
    // read state 404s and would leave the unread badge stuck. Mark those locally only.
    if (!id.startsWith('noti_')) {
      await apiRequest(`/notifications/${id}/read`, 'POST');
    }
    setNotifications(prev => prev.map(n => (n.id === id ? { ...n, read: true } : n)));
  };

  const markAllNotificationsRead = async () => {
    await apiRequest('/notifications/read-all', 'POST');
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  };

  // Referrals ----------------------------------------------------------------
  const fetchReferral = async (): Promise<MyReferral | null> => {
    try {
      const data = await apiRequest('/referrals/me', 'GET');
      if (!data || typeof data.code !== 'string') return null;
      const mine: MyReferral = {
        code: data.code,
        referredCount: typeof data.referredCount === 'number' ? data.referredCount : 0
      };
      setReferral(mine);
      return mine;
    } catch (e) {
      console.warn('Failed to load referral:', e);
      return null;
    }
  };

  // Bind the current account to a referrer via their code. The backend only allows
  // this before onboarding is complete (409 otherwise); we surface its message verbatim.
  const redeemReferral = async (code: string): Promise<void> => {
    const normalized = normalizeReferralCode(code);
    if (!isValidReferralCode(normalized)) {
      throw new Error('Enter a valid 8-character referral code.');
    }
    await apiRequest('/referrals/redeem', 'POST', { code: normalized });
    // Consume the pending invite code so it isn't re-applied on a later visit.
    localStorage.removeItem(PENDING_REFERRAL_KEY);
    setPendingReferralCode(null);
    addNotification(
      'Referral applied 🎁',
      "You're all linked up with your friend. Enjoy Meal Direct!",
      'general'
    );
  };

  // Toggle offline connection simulation
  const setOnlineStatus = (status: boolean) => {
    setIsOnline(status);
    setLastSyncTime(new Date().toLocaleTimeString());
    if (status) {
      addNotification('Back online 🤝', 'You are reconnected. Your menu and orders are up to date.', 'general');
    } else {
      addNotification('You are offline 🔌', 'You can still browse. Placing orders and payments are paused until you reconnect.', 'general');
    }
  };

  return (
    <MealDirectContext.Provider
      value={{
        user,
        onboardingData,
        signIn,
        signUp,
        requestPasswordReset,
        resendConfirmation,
        passwordRecovery,
        updatePassword,
        exitPasswordRecovery,
        completeOnboarding,
        updateProfile,
        uploadAvatar,
        signOut,

        campuses,
        locations,
        deliverySlots,
        vendors,
        menuItems,

        router,
        navigateTo,
        goBack,

        cart,
        addToCart,
        addItemsToCart,
        updateCartItemQuantity,
        removeFromCart,
        clearCart,
        setCartDateTimeLocation,
        setCartFulfillmentType,
        getCartQuote,
        fetchOrderQuote,
        validatePromo,
        restoreCheckoutCart,
        clearCheckoutCartBackup,

        orders,
        createOrder,
        checkoutAndPay,
        getWallet,
        getWalletLedger,
        requestDedicatedAccount,
        getWhatsAppLink,
        linkWhatsApp,
        unlinkWhatsApp,
        startWalletTopup,
        quoteWalletTopup,
        registerDeviceToken,
        unregisterDeviceToken,
        payOrder,
        refreshOrder,
        fetchPaymentStatus,
        progressOrderStatus,
        reorderOrder,

        escalations,
        createEscalation,

        reviews,
        createReview,
        menuItemReviews,
        createMenuItemReview,

        notifications,
        markNotificationRead,
        markAllNotificationsRead,
        refreshUserData: loadUserResources,

        isOnline,
        setOnlineStatus,
        lastSyncTime,

        currentDate,
        currentSlotId,
        currentLocationId,
        setCurrentDateTimeLocation,

        activeInAppAlert,
        dismissInAppAlert,

        savedLocationIds,
        toggleSaveLocation,

        favoriteItemIds,
        toggleFavoriteItem,

        referral,
        fetchReferral,
        redeemReferral,
        pendingReferralCode
      }}
    >
      {children}
    </MealDirectContext.Provider>
  );
};

export const useMealDirect = () => {
  const context = useContext(MealDirectContext);
  if (!context) throw new Error('useMealDirect must be used within a MealDirectProvider');
  return context;
};
