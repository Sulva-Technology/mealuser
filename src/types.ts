export interface Campus {
  id: string;
  name: string;
  code: string;
  slug?: string; // backend campus slug, matched against ?campus=<slug> links
}

export interface PresetLocation {
  id: string;
  campusId: string;
  name: string;
  zone: string; // backend zoneName, e.g. "Zone A"
  type: 'Hostel' | 'Department';
}

export interface DeliverySlot {
  id: string;
  time: string; // e.g. "08:00", "10:00", "12:00", "14:00", "17:00", "19:00"
  label: string; // e.g. "Breakfast (8:00 AM)", "Late Breakfast (10:00 AM)", "Lunch (12:00 PM)", etc.
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  priceKobo: number; // in integer kobo as requested
  imageUrl: string;
  category: string;
  availableQuantity: number;
  vendorId: string;
  // When true (e.g. a "wraps" swallow like eba/semo), the customer must pick exactly one
  // of the vendor's soups before this item can be added to the cart / ordered.
  requiresSoup?: boolean;
}

export interface SoupOption {
  id: string;
  name: string;
}

export interface Vendor {
  id: string;
  name: string;
  description: string;
  imageUrl: string;
  rating: number;
  reviewCount: number;
  featuredTags: string[];
  preparationTimeMins: number;
  // The vendor's active soups; rendered as the picker for any item with requiresSoup.
  soupOptions?: SoupOption[];
  // The vendor offers self-pickup; pickupInstructions says where to collect.
  pickupEnabled?: boolean;
  pickupInstructions?: string | null;
  // Daily pickup window, 24h "HH:MM" (Africa/Lagos); null = no stated hours.
  pickupOpensAt?: string | null;
  pickupClosesAt?: string | null;
}

export type FulfillmentType = 'delivery' | 'pickup';

export interface CartItem {
  menuItemId: string;
  quantity: number;
  // Display snapshot captured at add-time. The global catalog is slot/date-scoped
  // and can come back empty (e.g. a closed slot), which used to make cart rows
  // resolve to nothing and vanish. These let the cart render/price itself without
  // depending on the live catalog; the server quote stays the pricing authority.
  name?: string;
  priceKobo?: number;
  imageUrl?: string;
  // Chosen soup for a requiresSoup item. soupOptionId is sent to the backend per line;
  // soupName is the display snapshot for cart/receipt rows.
  soupOptionId?: string;
  soupName?: string;
}

export interface Cart {
  vendorId: string;
  items: CartItem[];
  deliverySlotId: string;
  deliveryDate: string; // YYYY-MM-DD
  deliveryLocationId: string;
  // 'pickup' = the customer collects from the vendor (no delivery fee, no location).
  fulfillmentType?: FulfillmentType;
}

export interface OrderQuote {
  subtotalKobo: number;
  deliveryFeeKobo: number; // Flat ₦200 (20000 kobo)
  totalKobo: number;
  itemCount: number;
  isValid: boolean;
  errors: string[];
}

// Authoritative server-computed quote (POST /v1/orders/quote)
export interface ServerQuoteItem {
  menuItemId: string;
  name: string;
  quantity: number;
  remainingQuantity: number;
  unitPriceKobo: number;
  lineTotalKobo: number;
}

export interface ServerQuote {
  currency: string;
  fulfillmentType?: FulfillmentType;
  foodSubtotalKobo: number;
  deliveryFeeKobo: number;
  serviceFeeKobo: number;
  discountKobo: number;
  // Large-order surcharge (1.5% + ₦100) applied when the total exceeds the ₦2,490
  // standard cap. ALREADY included in totalKobo — never recompute client-side.
  largeOrderSurchargeKobo: number;
  exceedsStandardCap: boolean;
  totalKobo: number;
  items: ServerQuoteItem[];
}

// Result of GET /v1/orders/{orderId}/payment-status, mapped for the UI.
// `paid`/`terminalFail` are derived; the rest are surfaced straight from the
// authoritative backend payment snapshot so screens can show a real reference/amount.
export interface PaymentStatusResult {
  orderStatus: OrderStatus;
  paid: boolean;
  terminalFail: boolean;
  reference?: string;
  paidAmountKobo?: number;
  expectedAmountKobo?: number;
  paidAt?: string;
  rawPaymentStatus?: string;
}

export type OrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAID'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'PICKED_UP'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CONFIRMED'
  | 'ESCALATED'
  | 'CANCELLED'
  | 'REFUNDED'
  | 'EXPIRED'
  | 'ADMINISTRATIVELY_COMPLETED';

export interface OrderStatusHistory {
  status: OrderStatus;
  timestamp: string;
  title: string;
  description: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  userId: string;
  vendorId: string;
  campusId: string;
  locationId: string;
  slotId: string;
  deliveryDate: string;
  items: {
    menuItemId: string;
    name: string;
    priceKobo: number;
    quantity: number;
    soupName?: string | null;
  }[];
  subtotalKobo: number;
  deliveryFeeKobo: number;
  // Surcharge paid on large orders, in kobo. 0 for normal orders. Included in totalKobo.
  largeOrderSurchargeKobo: number;
  totalKobo: number;
  status: OrderStatus;
  statusHistory: OrderStatusHistory[];
  // 4-digit code the customer reads aloud to the rider after receiving the order.
  deliveryCode?: string | null;
  deliveryHandoff?: {
    code: string;
    instruction: string;
  } | null;
  paymentReference?: string;
  requestId: string;
  createdAt: string;
  hasEscalation: boolean;
  hasReview: boolean;
  specialInstructions?: string;
  roomNumber?: string | null;
  // 'pickup' orders are collected from the vendor; absent on older payloads = delivery.
  fulfillmentType?: FulfillmentType;
  // Where to collect a pickup order (the vendor's instructions).
  pickupInstructions?: string | null;
  pickupOpensAt?: string | null;
  pickupClosesAt?: string | null;
  // Delivery batch this order belongs to, when batched. Powers the batch chat.
  batchId?: string | null;
}

export type ChatSenderRole = 'rider' | 'customer' | 'vendor' | 'admin';

export interface ChatMessage {
  id: string;
  batchId: string;
  senderUserId: string;
  senderLabel: string;
  senderRole: ChatSenderRole;
  body: string;
  // text = ordinary message; location = a map pin the rider shared.
  kind: 'text' | 'location';
  latitude: number | null;
  longitude: number | null;
  createdAt: string;
  mine: boolean;
}

export interface ChatStatus {
  // True from the moment the rider accepts the batch until the chat expires.
  open: boolean;
  expiresAt: string | null;
  canPost: boolean;
}

export interface Notification {
  id: string;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
  type: 'order_status' | 'general' | 'support_update';
  orderId?: string;
}

export interface Escalation {
  id: string;
  orderId: string;
  category: 'NON_DELIVERY' | 'INCOMPLETE_OR_WRONG_FOOD' | 'QUALITY' | 'PACKAGING' | 'DELAY' | 'OTHER';
  description: string;
  status: 'PENDING' | 'RESOLVED';
  createdAt: string;
  replyMessage?: string;
}

export interface Review {
  orderId: string;
  rating: number;
  comment: string;
  createdAt: string;
}

// GET /v1/referrals/me — the user's own referral code plus how many people they
// have referred. `code` is 8 Crockford base32 chars (pattern ^[0-9A-HJ-NP-TV-Z]{8}$).
export interface MyReferral {
  code: string;
  referredCount: number;
}

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  campusId?: string;
  defaultLocationId?: string;
  avatarUrl?: string;
  isOnboarded: boolean;
}

export type RoutePath =
  | '/'
  | '/auth/sign-in'
  | '/auth/callback'
  | '/onboarding'
  | '/home'
  | '/vendors'
  | '/cart'
  | '/checkout'
  | '/orders'
  | '/notifications'
  | '/profile'
  | '/wallet'
  | '/offline'; // We use simple state-routing which handles dynamic IDs easily in active props.

export interface MenuItemReview {
  id: string;
  menuItemId: string;
  rating: number;
  comment: string;
  userName: string;
  createdAt: string;
}

// --- v2 wallet ---
export type PaymentMethod = 'wallet' | 'paystack';

export interface DedicatedAccount {
  accountNumber: string;
  accountName: string;
  bankName: string;
  bankSlug: string;
  status: string;
}

export interface Wallet {
  balanceKobo: number;
  currency: string;
  status: string; // active | frozen | ...
  minTopupKobo: number;
  maxBalanceKobo: number;
  /** Fee on bank transfers into the dedicated account (basis points; 100 = 1%). */
  dedicatedAccountFeeBps?: number;
  /** Maximum fee per dedicated-account transfer in kobo (0 = no cap). */
  dedicatedAccountFeeCapKobo?: number;
  dedicatedAccount: DedicatedAccount | null;
  /** 'none' | 'pending' | 'active' | 'failed' | 'deactivated' (newer backends only). */
  dedicatedAccountStatus?: string;
  /** Why the last attempt failed, when dedicatedAccountStatus is 'failed'. */
  dedicatedAccountError?: string | null;
}

export interface WalletLedgerEntry {
  id: string;
  entryType: string;
  amountKobo: number; // signed: credits +, debits -
  balanceAfterKobo: number;
  orderId: string | null;
  orderNumber: string | null;
  providerReference: string | null;
  reason: string | null;
  createdAt: string;
}

/** Whether the customer's WhatsApp number is linked for ordering. */
export interface WhatsAppLinkStatus {
  linked: boolean;
  /** Last four digits only, e.g. "••••5678". Present when linked. */
  maskedNumber?: string;
  linkedAt?: string;
}
