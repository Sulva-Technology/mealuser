import React, { useState } from 'react';
import { useMealDirect } from '../store';
import { AppShell, GlassPanel, Currency, LoadingSkeleton, MessageModal } from './CommonUI';
import { DeliveredAnimation } from './DeliveredAnimation';
import { resolveImage, handleImageError } from '../utils/images';
import { LiveTrackerPip } from './LiveTrackerPip';
import { ChatPanel } from './ChatPanel';
import { buildSupportMailto, copyToClipboard, LEGAL_LINKS } from '../utils/support';
import { launchPaystackCheckout } from '../utils/paystackPopup';
import {
  ArrowLeft,
  Clock,
  MapPin,
  CheckCircle2,
  AlertTriangle,
  MessageSquare,
  ShieldAlert,
  GraduationCap,
  Sparkles,
  Copy,
  Check,
  Send,
  Star,
  Play,
  HelpCircle,
  ClipboardList,
  CreditCard,
  Receipt as ReceiptIcon,
  ShieldCheck,
  RotateCcw,
  KeyRound
} from 'lucide-react';
import { Escalation, OrderStatus } from '../types';
import { formatPickupHours } from '../utils/pickupHours';

interface OrderDetailProps {
  orderId: string;
}

// An order counts as paid once it has moved past the pre-payment / dead states.
function isOrderPaid(status: OrderStatus): boolean {
  return !['PENDING_PAYMENT', 'CANCELLED', 'EXPIRED'].includes(status);
}

// Customer-facing cancellation eligibility. The backend exposes NO customer cancel
// endpoint (cancellation/refunds are admin-only), so this only communicates whether
// it's still reasonable to request one via support, based on order progress.
function cancellationNotice(status: OrderStatus): { canRequest: boolean; text: string } {
  switch (status) {
    case 'PENDING_PAYMENT':
      return { canRequest: true, text: 'This order can still be cancelled before payment is confirmed.' };
    case 'PAID':
      return { canRequest: true, text: 'Payment received. You can request a cancellation until the vendor accepts.' };
    case 'ACCEPTED':
      return { canRequest: false, text: 'The vendor has accepted this order, so it can no longer be cancelled here.' };
    case 'PREPARING':
      return { canRequest: false, text: 'Your order is being prepared and can no longer be cancelled.' };
    case 'READY':
    case 'PICKED_UP':
    case 'OUT_FOR_DELIVERY':
      return { canRequest: false, text: 'Your order is on its way and can no longer be cancelled.' };
    case 'DELIVERED':
    case 'CONFIRMED':
    case 'ADMINISTRATIVELY_COMPLETED':
      return { canRequest: false, text: 'This order is complete and cannot be cancelled.' };
    case 'CANCELLED':
      return { canRequest: false, text: 'This order has been cancelled.' };
    case 'REFUNDED':
      return { canRequest: false, text: 'This order was refunded.' };
    default:
      return { canRequest: false, text: 'Cancellation is handled by support for this order.' };
  }
}

export const OrderDetailView: React.FC<OrderDetailProps> = ({ orderId }) => {
  const {
    orders,
    navigateTo,
    payOrder,
    progressOrderStatus,
    escalations,
    createEscalation,
    reviews,
    createReview,
    isOnline,
    locations: PRESET_LOCATIONS,
    deliverySlots: DELIVERY_SLOTS,
    vendors: VENDORS,
    menuItems: MENU_ITEMS
  } = useMealDirect();

  // URL state checking
  const hash = window.location.hash || '';
  const isEscalatePage = hash.endsWith('/escalate');
  const isReviewPage = hash.endsWith('/review');

  // Copy state
  const [copied, setCopied] = useState(false);
  const [copiedRef, setCopiedRef] = useState(false);

  // Batch chat overlay
  const [showChat, setShowChat] = useState(false);

  // Form states for support escalations
  const [escalateCategory, setEscalateCategory] = useState<Escalation['category']>('NON_DELIVERY');
  const [escalateDescription, setEscalateDescription] = useState('');
  const [escalateSubmitted, setEscalateSubmitted] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Form states for reviews
  const [reviewRating, setReviewRating] = useState<number>(5);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSubmitted, setReviewSubmitted] = useState(false);
  const [reviewHoverStar, setReviewHoverStar] = useState<number | null>(null);

  // Celebration state for delivered status trigger
  const [showDeliveredCelebration, setShowDeliveredCelebration] = useState(false);

  // Cancellation help modal. Declared with the other hooks — BEFORE any early return —
  // so hook order stays stable when `order` resolves from null to found on a deep link.
  const [showCancelModal, setShowCancelModal] = useState(false);

  // Find order
  const order = orders.find(o => o.id === orderId);

  // Status Change observation
  const [lastStatus, setLastStatus] = useState<string>(order ? order.status : '');

  React.useEffect(() => {
    if (order && order.status === 'DELIVERED' && lastStatus !== 'DELIVERED') {
      setShowDeliveredCelebration(true);
    }
    if (order) {
      setLastStatus(order.status);
    }
  }, [order?.status, lastStatus]);

  if (!order) {
    return (
      <AppShell activeTab="orders">
        <div className="text-center py-12 bg-white rounded-2xl border border-red-200">
          <ShieldAlert className="w-12 h-12 text-danger mx-auto mb-3" />
          <p className="text-sm font-bold text-emerald-strong">Order record '{orderId}' is not found.</p>
          <button onClick={() => navigateTo('/orders')} className="mt-4 px-4 py-2 bg-emerald-deep text-white rounded-xl text-xs font-bold cursor-pointer">
            View All Orders
          </button>
        </div>
      </AppShell>
    );
  }

  const activeVendor = VENDORS.find(v => v.id === order.vendorId);
  const activeLocation = PRESET_LOCATIONS.find(l => l.id === order.locationId);
  const isPickupOrder = order.fulfillmentType === 'pickup';
  const activeSlot = DELIVERY_SLOTS.find(s => s.id === order.slotId);

  // Check related support tickets
  const relatedEscalations = escalations.filter(e => e.orderId === orderId);

  const handleCopyOrderNumber = () => {
    navigator.clipboard.writeText(order.orderNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCancelOrder = () => {
    setShowCancelModal(false);
    navigateTo(`/orders/${order.id}/escalate`);
  };

  const handleRefreshStatus = () => {
    progressOrderStatus(order.id);
  };

  const handleResumePayment = async () => {
    setActionError(null);
    try {
      const launch = await payOrder(order.id);
      const statusPath = `/payment/status/${order.id}`;
      const mode = await launchPaystackCheckout(launch, {
        onSuccess: () => navigateTo(statusPath),
        onCancel: () => navigateTo(`${statusPath}?status=cancelled`)
      });
      if (mode === 'popup') navigateTo(statusPath);
    } catch (err: any) {
      setActionError(err?.message || 'Could not resume payment. Please try again.');
    }
  };

  const handleSubmitEscalation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!escalateDescription.trim()) return;

    setActionError(null);
    try {
      await createEscalation(order.id, escalateCategory, escalateDescription);
      setEscalateSubmitted(true);
      setTimeout(() => {
        navigateTo(`/orders/${orderId}`);
      }, 1200);
    } catch (err: any) {
      setActionError(err?.message || 'Could not submit the support ticket. Please try again.');
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    try {
      await createReview(order.id, reviewRating, reviewComment);
      setReviewSubmitted(true);
      setTimeout(() => {
        navigateTo(`/orders/${orderId}`);
      }, 1200);
    } catch (err: any) {
      setActionError(err?.message || 'Could not submit your review. Please try again.');
    }
  };

  // RENDER ESCALATING FORM SCREEN
  if (isEscalatePage) {
    return (
      <AppShell activeTab="orders">
        <button
          onClick={() => navigateTo(`/orders/${orderId}`)}
          className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-deep hover:underline cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to order</span>
        </button>

        <section className="mb-6">
          <h2 className="font-display font-black text-2xl text-emerald-strong">Report an issue</h2>
          <p className="text-xs text-muted-grey">Tell us what went wrong and our support team will help.</p>
        </section>

        <MessageModal
          open={!!actionError}
          message={actionError || ''}
          variant="error"
          confirmLabel="Close"
          onClose={() => setActionError(null)}
        />

        {escalateSubmitted ? (
          <GlassPanel className="p-8 text-center border-t-4 border-t-red-500 max-w-md mx-auto">
            <CheckCircle2 className="w-12 h-12 text-emerald-strong mx-auto mb-4 animate-bounce" />
            <h3 className="font-display font-bold text-base text-emerald-strong">Issue reported ✅</h3>
            <p className="text-xs text-muted-grey mt-1">Our support team has been notified and will be in touch shortly.</p>
          </GlassPanel>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6" id="escalation_form_wrapper">
            <form onSubmit={handleSubmitEscalation} className="md:col-span-2 space-y-6">
              <GlassPanel className="p-6">
                <div className="space-y-4">
                  <div>
                    <label className="text-[10px] font-bold text-muted-grey block mb-1.5 uppercase">What went wrong?</label>
                    <select
                      value={escalateCategory}
                      onChange={(e) => setEscalateCategory(e.target.value as any)}
                      className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-deep cursor-pointer"
                    >
                      <option value="NON_DELIVERY">Not delivered (my order has not arrived)</option>
                      <option value="INCOMPLETE_OR_WRONG_FOOD">Wrong or missing items</option>
                      <option value="QUALITY">Food quality (e.g. cold food)</option>
                      <option value="PACKAGING">Packaging or missing spoons</option>
                      <option value="DELAY">Late delivery</option>
                      <option value="OTHER">Something else</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-bold text-muted-grey block mb-1.5 uppercase">Describe the issue</label>
                    <textarea
                      placeholder="Be specific. Incomplete orders undergo camera inspection at the meal kitchen before credit resolution..."
                      rows={4}
                      value={escalateDescription}
                      onChange={(e) => setEscalateDescription(e.target.value)}
                      className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-emerald-deep resize-none leading-relaxed"
                      required
                    />
                  </div>
                </div>
              </GlassPanel>

              <button
                type="submit"
                className="w-full sm:w-auto px-8 py-4 bg-danger hover:bg-red-700 text-white font-bold text-xs rounded-xl cursor-pointer transition shadow-lg shadow-red-200 flex items-center justify-center gap-1"
                id="submit_escalate_form"
              >
                <Send className="w-4 h-4" />
                Submit support ticket
              </button>
            </form>

            {/* Context parameters sidebar card */}
            <div>
              <GlassPanel className="p-5 bg-neutral-50/50 border border-emerald-deep/10">
                <h4 className="font-display font-bold text-xs text-emerald-strong mb-3">Order details</h4>
                
                <div className="space-y-4 text-xs grayscale-[30%] opacity-80">
                  <div>
                    <span className="text-[9px] text-muted-grey block uppercase font-bold">Order code</span>
                    <span className="font-mono font-bold text-emerald-strong">{order.orderNumber}</span>
                  </div>
                  <div>
                    <span className="text-[9px] text-muted-grey block uppercase font-bold">Vendor</span>
                    <span className="font-bold text-ink-deep">{activeVendor?.name}</span>
                  </div>
                  <div>
                    <span className="text-[9px] text-muted-grey block uppercase font-bold">Total</span>
                    <Currency kobo={order.totalKobo} className="font-mono font-bold text-ink-deep" />
                  </div>
                </div>
              </GlassPanel>
            </div>
          </div>
        )}
      </AppShell>
    );
  }

  // RENDER GUEST REVIEW FORM SCREEN
  if (isReviewPage) {
    return (
      <AppShell activeTab="orders">
        <button
          onClick={() => navigateTo(`/orders/${orderId}`)}
          className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-deep hover:underline cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to order</span>
        </button>

        <section className="mb-6">
          <h2 className="font-display font-black text-2xl text-emerald-strong font-bold">Rate your order</h2>
          <p className="text-xs text-muted-grey">Your feedback helps other students and our vendors.</p>
        </section>

        <MessageModal
          open={!!actionError}
          message={actionError || ''}
          variant="error"
          confirmLabel="Close"
          onClose={() => setActionError(null)}
        />

        {reviewSubmitted ? (
          <GlassPanel className="p-8 text-center border-t-4 border-t-mango-warm max-w-md mx-auto">
            <CheckCircle2 className="w-12 h-12 text-emerald-strong mx-auto mb-4 animate-bounce" />
            <h3 className="font-display font-bold text-base text-emerald-strong">Review Logged! ⭐</h3>
            <p className="text-xs text-muted-grey mt-1">Thank you. Your feedback inspires launch kitchens.</p>
          </GlassPanel>
        ) : (
          <div className="max-w-md mx-auto">
            <form onSubmit={handleSubmitReview} className="space-y-6">
              <GlassPanel className="p-6">
                {/* Custom Stars Selection HUD */}
                <div className="text-center mb-6">
                  <span className="text-[10px] font-bold text-muted-grey block mb-2 uppercase">Select Star Rating</span>
                  
                  <div className="flex items-center justify-center gap-1.5">
                    {[1, 2, 3, 4, 5].map(starNum => {
                      const isLit = reviewHoverStar !== null ? (starNum <= reviewHoverStar) : (starNum <= reviewRating);
                      return (
                        <button
                          key={starNum}
                          type="button"
                          onMouseEnter={() => setReviewHoverStar(starNum)}
                          onMouseLeave={() => setReviewHoverStar(null)}
                          onClick={() => setReviewRating(starNum)}
                          className="p-1 cursor-pointer transition transform active:scale-90"
                          id={`star_selector_${starNum}`}
                        >
                          <Star className={`w-8 h-8 transition duration-150 ${
                            isLit
                              ? 'fill-mango-warm stroke-mango-warm text-mango-warm scale-105'
                              : 'text-neutral-300 hover:text-mango-warm'
                          }`} />
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-[11px] font-bold block mt-2 text-emerald-strong uppercase tracking-wide">
                    {reviewRating === 1 && '1/5 Poor Hygiene / Taste'}
                    {reviewRating === 2 && '2/5 Below Expectations'}
                    {reviewRating === 3 && '3/5 Tolerable and Moderate'}
                    {reviewRating === 4 && '4/5 Very Delicious'}
                    {reviewRating === 5 && '5/5 Outstanding Meal & Packaging'}
                  </span>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-muted-grey block mb-1.5 uppercase">Write Comments feedback</label>
                  <textarea
                    placeholder="Describe packaging quality, food temperature, spice ratios, or spoons accuracy..."
                    rows={4}
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                    className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-emerald-deep resize-none leading-relaxed"
                  />
                </div>
              </GlassPanel>

              <button
                type="submit"
                className="w-full py-4.5 bg-emerald-deep hover:bg-emerald-strong text-white font-bold text-xs rounded-xl shadow-lg cursor-pointer shadow-emerald-deep/15 active:scale-95 transition"
                id="submit_review_form"
              >
                Submit review
              </button>
            </form>
          </div>
        )}
      </AppShell>
    );
  }

  // STANDARD HIGH FIDELITY TRACKER DETAILS RENDER
  return (
    <AppShell activeTab="orders">
      {showDeliveredCelebration && (
        <DeliveredAnimation
          orderNumber={order.orderNumber}
          onDismiss={() => setShowDeliveredCelebration(false)}
        />
      )}

      <MessageModal
        open={!!actionError}
        message={actionError || ''}
        variant="error"
        confirmLabel="Close"
        onClose={() => setActionError(null)}
      />
      <button
        onClick={() => navigateTo('/orders')}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-deep hover:underline cursor-pointer"
        id="back-to-orders-list"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back to orders</span>
      </button>

      {/* 1. Header order HUD bar */}
      <section className="mb-6" id="order_hud">
        <GlassPanel className="p-5 border-l-4 border-l-mango-warm flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-mono font-bold text-emerald-strong bg-emerald-deep/5 px-2 py-0.5 rounded border border-emerald-deep/8 select-all">
                {order.orderNumber}
              </span>
              <button
                onClick={handleCopyOrderNumber}
                className="text-[10px] bg-neutral-100 hover:bg-neutral-200 hover:text-emerald-deep text-muted-grey p-1 rounded-md transition flex items-center gap-0.5 cursor-pointer border border-neutral-200"
                title="Copy order ID number"
                id="copy_order_id_btn"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-strong" /> : <Copy className="w-3 h-3" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <p className="text-[10px] text-muted-grey mt-1.5">Placed {new Date(order.createdAt).toLocaleDateString()}</p>
          </div>

          <div className="text-right shrink-0">
            <span className="text-[9px] text-muted-grey block uppercase font-bold">Order total</span>
            <Currency kobo={order.totalKobo} className="text-base font-black text-emerald-strong select-all" />
          </div>
        </GlassPanel>

        {/* Picture in Picture Live Tracker Widget */}
        <LiveTrackerPip order={order} />
      </section>

      {/* Delivery/pickup confirmation code. Read aloud only when the rider (or vendor, for pickup) hands over the order. */}
      {!['PENDING_PAYMENT', 'CANCELLED', 'REFUNDED', 'EXPIRED', 'CONFIRMED'].includes(order.status) && order.deliveryCode && (
        <section className="mb-6 animate-fade-in" id="delivery_code_box">
          <div className="rounded-2xl p-6 bg-emerald-deep text-white shadow-lg shadow-emerald-deep/20 border border-emerald-strong text-center">
            <div className="flex items-center justify-center gap-1.5 mb-2">
              <KeyRound className="w-4 h-4 text-mango-warm" />
              <h4 className="text-[11px] font-bold uppercase tracking-wide text-mango-warm">{isPickupOrder ? 'Pickup code' : 'Delivery confirmation code'}</h4>
            </div>
            <p className="text-[11px] text-white/80 leading-relaxed max-w-xs mx-auto">
              {isPickupOrder
                ? 'Show this code to the vendor when you collect your order:'
                : 'Keep this code. Give it to the rider only after you receive your order:'}
            </p>
            <div className="mt-3 font-mono font-black text-5xl sm:text-6xl tracking-[0.25em] select-all tabular-nums">
              {order.deliveryCode}
            </div>
            {isPickupOrder && order.pickupInstructions && (
              <p className="mt-3 text-[11px] text-white/80 leading-relaxed max-w-xs mx-auto">Collect from: {order.pickupInstructions}</p>
            )}
            {isPickupOrder && formatPickupHours(order) && (
              <p className="mt-1 text-[11px] text-white/80 leading-relaxed max-w-xs mx-auto">Pickup hours: {formatPickupHours(order)}</p>
            )}
          </div>
        </section>
      )}

      {/* Batch chat entry — available once the order is in a delivery batch. */}
      {order.batchId && !['PENDING_PAYMENT', 'CANCELLED', 'REFUNDED', 'EXPIRED'].includes(order.status) && (
        <section className="mb-6" id="batch_chat_box">
          <button
            onClick={() => setShowChat(true)}
            className="w-full flex items-center justify-between gap-3 rounded-2xl p-4 bg-emerald-deep/5 border border-emerald-deep/12 hover:bg-emerald-deep/10 transition text-left cursor-pointer active:scale-[0.99]"
            id="open_batch_chat_btn"
          >
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-deep/10 text-emerald-strong flex items-center justify-center">
                <MessageSquare className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-emerald-strong">Chat with your rider</h4>
                <p className="text-[9px] text-muted-grey mt-0.5">Message the rider handling your delivery. Your name stays private.</p>
              </div>
            </div>
            <Send className="w-4 h-4 text-emerald-strong" />
          </button>
        </section>
      )}

      {showChat && order.batchId && <ChatPanel batchId={order.batchId} onClose={() => setShowChat(false)} />}

      {/* 2. Live status refresh — pulls the latest authoritative status from the backend */}
      {['CONFIRMED', 'CANCELLED', 'REFUNDED'].indexOf(order.status) === -1 && (
        <section className="mb-6" id="status_refresh_box">
          <div className="bg-emerald-deep/5 border border-emerald-deep/12 rounded-2xl p-4 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-emerald-deep/10 text-emerald-strong flex items-center justify-center font-display font-medium text-xs scale-90">
                ★
              </div>
              <div>
                <h4 className="text-xs font-bold text-emerald-strong">Live Order Status</h4>
                <p className="text-[9px] text-muted-grey mt-0.5">Status updates automatically. Tap refresh to check for the latest update now.</p>
              </div>
            </div>

            <button
              onClick={handleRefreshStatus}
              disabled={!isOnline}
              className="px-4 py-2 bg-emerald-strong hover:bg-emerald-deep disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-[10px] rounded-xl flex items-center gap-1 cursor-pointer transition active:scale-95 shadow-xs"
              id="refresh_status_btn"
            >
              <Play className="w-3 h-3 text-mango-warm fill-mango-warm" />
              <span>Refresh Status</span>
            </button>
          </div>
        </section>
      )}

      {/* 3. Render tracking timeline list */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6" id="order_tracking_details_stage">
        {/* Left segments tracking timeline */}
        <div className="md:col-span-2 space-y-6">
          <GlassPanel className="p-6">
            <h3 className="font-display font-bold text-sm text-emerald-strong mb-6 flex items-center gap-1.5">
              <Clock className="w-4.5 h-4.5 text-emerald-deep" />
              Order timeline
            </h3>

            {/* Custom dynamic timeline stack */}
            <div className="space-y-6 relative before:absolute before:left-3 before:top-2 before:bottom-2 before:w-[2px] before:bg-neutral-100">
              {order.statusHistory.slice().reverse().map((hist, histIdx) => {
                const isLatest = histIdx === 0;
                
                return (
                  <div key={histIdx} className="flex gap-4 relative animate-fade-in">
                    <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border z-10 ${
                      isLatest
                        ? 'bg-emerald-deep text-white border-emerald-strong shadow shadow-emerald-deep/20 scale-105'
                        : 'bg-white text-muted-grey border-neutral-200'
                    }`}>
                      <span className="text-[10px]">{isLatest ? '★' : '•'}</span>
                    </div>

                    <div className="flex-1">
                      <div className="flex items-center justify-between gap-4">
                        <h4 className={`text-xs font-bold leading-normal ${isLatest ? 'text-emerald-strong text-sm' : 'text-neutral-500'}`}>
                          {hist.title}
                        </h4>
                        <span className="text-[9px] text-muted-grey font-mono">{new Date(hist.timestamp).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
                      </div>
                      <p className="text-[10px] text-muted-grey mt-1 leading-relaxed">{hist.description}</p>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Delivered is terminal — v2 removed the customer confirm-receipt step. */}
            {order.status === 'DELIVERED' && (
              <div className="mt-8 pt-6 border-t border-emerald-deep/8 text-center bg-emerald-deep/5 -mx-6 -mb-6 p-6 rounded-b-2xl animate-fade-in" id="delivered_gateway">
                <CheckCircle2 className="w-10 h-10 text-emerald-deep mx-auto mb-3" />
                <h4 className="text-xs font-bold text-emerald-strong">Your order has been delivered</h4>
                <p className="text-[10px] text-muted-grey max-w-sm mx-auto mt-1 leading-relaxed">
                  Enjoy your meal! Scroll down to leave a review and share feedback with the vendor.
                </p>
              </div>
            )}
          </GlassPanel>

          {/* Related Support Logs case if active */}
          {relatedEscalations.length > 0 && (
            <GlassPanel className="p-6 border-t-[4px] border-t-red-500">
              <h3 className="font-display font-bold text-sm text-danger mb-4 flex items-center gap-1.5" id="related_support_cases">
                <ShieldAlert className="w-4.5 h-4.5 text-danger" />
                Active Support Ticket Logs
              </h3>

              <div className="space-y-4">
                {relatedEscalations.map((esc, eIdx) => (
                  <div key={eIdx} className="bg-red-50/40 border border-red-100 p-4 rounded-xl text-xs flex flex-col gap-2 animate-fade-in">
                    <div className="flex items-center justify-between border-b border-red-100/60 pb-2">
                      <span className="font-bold text-danger">Issue: {esc.category.replace(/_/g, ' ')}</span>
                      <span className={`px-2 py-0.5 rounded text-[8px] font-black uppercase ${esc.status === 'RESOLVED' ? 'bg-emerald-deep/10 text-emerald-strong' : 'bg-red-100 text-red-700 animate-pulse'}`}>
                        {esc.status}
                      </span>
                    </div>
                    <p className="text-muted-grey text-[11px] leading-relaxed italic">"{esc.description}"</p>
                    {esc.replyMessage && (
                      <div className="mt-2 bg-white/70 p-3 rounded-lg border border-neutral-100 text-[10px] text-emerald-strong leading-normal">
                        <strong>Lead Agent Resolution Response:</strong> {esc.replyMessage}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </GlassPanel>
          )}

          {/* Itemized summary list */}
          <GlassPanel className="p-6">
            <h3 className="font-display font-bold text-sm text-emerald-strong mb-4">Items</h3>

            <div className="divide-y divide-emerald-deep/6">
              {order.items.map((it, iIdx) => (
                <div key={iIdx} className="py-3.5 first:pt-0 last:pb-0 text-xs">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-emerald-strong truncate">{it.name}</p>
                      <span className="text-[10px] text-muted-grey block mt-0.5">Qty: {it.quantity}</span>
                      {it.soupName && (
                        <span className="text-[10px] font-semibold text-emerald-strong block mt-0.5">🍲 {it.soupName}</span>
                      )}
                    </div>
                    <Currency kobo={it.priceKobo * it.quantity} className="font-mono text-ink-deep font-bold shrink-0" />
                  </div>
                </div>
              ))}
            </div>
          </GlassPanel>

          {order.specialInstructions && (
            <GlassPanel className="p-6 border-l-4 border-l-amber-500 bg-amber-500/5 animate-fade-in">
              <h3 className="font-display font-bold text-sm text-emerald-strong mb-3 flex items-center gap-1.5">
                <ClipboardList className="w-4 h-4 text-amber-500 shrink-0" />
                <span>Special Instructions</span>
              </h3>
              <p className="text-xs text-[#2A3B34] leading-relaxed font-semibold bg-white/80 p-3.5 rounded-xl border border-emerald-deep/10 shadow-xs whitespace-pre-wrap">
                {order.specialInstructions}
              </p>
            </GlassPanel>
          )}

          {order.roomNumber && (
            <GlassPanel className="p-6 border-l-4 border-l-emerald-deep bg-emerald-deep/5 animate-fade-in">
              <h3 className="font-display font-bold text-sm text-emerald-strong mb-3 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-emerald-deep shrink-0" />
                <span>Hostel Room</span>
              </h3>
              <p className="text-xs text-[#2A3B34] leading-relaxed font-semibold bg-white/80 p-3.5 rounded-xl border border-emerald-deep/10 shadow-xs">
                {order.roomNumber}
              </p>
            </GlassPanel>
          )}
        </div>

        {/* Right Segments Meta panel */}
        <div className="space-y-6">
          {/* Payment summary card */}
          {(() => {
            const paid = isOrderPaid(order.status);
            const cancel = cancellationNotice(order.status);
            const supportHref = buildSupportMailto({
              orderId: order.id,
              orderNumber: order.orderNumber,
              paymentReference: order.paymentReference,
              status: order.status,
              category: 'Order / payment issue'
            });
            const debitedHref = buildSupportMailto({
              orderId: order.id,
              orderNumber: order.orderNumber,
              paymentReference: order.paymentReference,
              status: order.status,
              category: 'Debited but order pending'
            });
            return (
              <GlassPanel className="p-5 text-xs border border-emerald-deep/12 space-y-3.5" id="order_payment_card">
                <h4 className="font-display font-bold text-emerald-strong border-b border-neutral-200/60 pb-2.5 flex items-center gap-1.5">
                  <CreditCard className="w-4 h-4 text-emerald-deep" />
                  Payment
                </h4>

                <div className="flex items-center justify-between">
                  <span className="text-muted-grey">Payment status</span>
                  <span className={`font-black uppercase text-[10px] px-2 py-0.5 rounded ${
                    order.status === 'REFUNDED'
                      ? 'bg-amber-50 text-warning'
                      : paid ? 'bg-emerald-deep/10 text-emerald-strong' : 'bg-amber-50 text-warning'
                  }`}>
                    {order.status === 'REFUNDED' ? 'Refunded' : paid ? 'Paid' : 'Awaiting payment'}
                  </span>
                </div>

                {order.largeOrderSurchargeKobo > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-grey shrink-0">Large order surcharge</span>
                    <Currency kobo={order.largeOrderSurchargeKobo} className="font-semibold text-ink-deep" />
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-grey shrink-0">{paid ? 'Amount paid' : 'Amount due'}</span>
                  <Currency kobo={order.totalKobo} className="font-bold text-ink-deep" />
                </div>

                {order.paymentReference && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-grey shrink-0">Reference</span>
                    <button
                      onClick={async () => {
                        if (await copyToClipboard(order.paymentReference!)) {
                          setCopiedRef(true);
                          setTimeout(() => setCopiedRef(false), 1800);
                        }
                      }}
                      className="flex items-center gap-1 font-mono text-[10px] text-emerald-strong hover:text-emerald-deep cursor-pointer min-w-0"
                      title="Copy payment reference"
                    >
                      <span className="truncate max-w-[130px]">{order.paymentReference}</span>
                      {copiedRef ? <Check className="w-3 h-3 shrink-0" /> : <Copy className="w-3 h-3 shrink-0 opacity-60" />}
                    </button>
                  </div>
                )}

                {/* Refund visibility */}
                {order.status === 'REFUNDED' && (
                  <div className="flex items-start gap-1.5 text-[10px] text-warning bg-amber-50 border border-amber-200 rounded-lg p-2 leading-relaxed">
                    <RotateCcw className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>This order was refunded. Refunds may take time to appear depending on your bank.</span>
                  </div>
                )}

                {/* Cancellation visibility */}
                <div className="text-[10px] text-muted-grey leading-relaxed border-t border-neutral-200/60 pt-2.5">
                  {cancel.text}
                </div>

                <div className="flex flex-col gap-2 pt-1">
                  {paid && (
                    <button
                      onClick={() => navigateTo(`/orders/${orderId}/receipt`)}
                      className="w-full py-2.5 bg-emerald-deep/10 hover:bg-emerald-deep/15 text-emerald-strong font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5"
                      id="view_receipt_btn"
                    >
                      <ReceiptIcon className="w-4 h-4" /> View receipt
                    </button>
                  )}
                  {order.status === 'PENDING_PAYMENT' && (
                    <a
                      href={debitedHref}
                      className="w-full py-2.5 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-warning font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5 text-center"
                    >
                      I was debited but my order is pending
                    </a>
                  )}
                  <a
                    href={supportHref}
                    className="w-full py-2.5 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 text-muted-grey font-bold text-xs rounded-xl transition cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    <HelpCircle className="w-4 h-4" /> Contact support
                  </a>
                </div>

                <div className="flex items-center justify-center gap-1.5 text-[9px] text-muted-grey pt-1">
                  <ShieldCheck className="w-3 h-3 text-emerald-deep" />
                  <a href={LEGAL_LINKS.refundPolicy} target="_blank" rel="noopener noreferrer" className="underline">Refund policy</a>
                </div>
              </GlassPanel>
            );
          })()}

          <GlassPanel className="p-5 text-xs bg-neutral-50/50 border border-emerald-deep/10 space-y-4">
            <h4 className="font-display font-bold text-ink-deep border-b border-neutral-200/60 pb-2.5">Kitchen partner</h4>
            
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-neutral-100">
                <img src={resolveImage(activeVendor?.imageUrl, activeVendor?.name || 'vendor')} onError={handleImageError(activeVendor?.name || 'vendor')} alt={activeVendor?.name} className="w-full h-full object-cover" />
              </div>
              <div>
                <h5 className="font-bold text-emerald-strong">{activeVendor?.name}</h5>
                <p className="text-[10.5px] text-muted-grey mt-0.5">Vendor</p>
              </div>
            </div>
          </GlassPanel>

          <GlassPanel className="p-5 text-xs bg-neutral-50/50 border border-emerald-deep/10 space-y-3">
            <h4 className="font-display font-medium text-xs text-ink-deep border-b border-neutral-200/60 pb-2.5">{isPickupOrder ? 'Pickup details' : 'Delivery details'}</h4>

            {isPickupOrder ? (
              <div>
                <span className="text-[9px] text-[#617069] uppercase font-semibold">Fulfilment</span>
                <p className="font-bold text-emerald-strong mt-0.5">Pickup from the vendor</p>
                {order.pickupInstructions && <span className="text-[10px] text-[#617069] font-medium block mt-0.5">{order.pickupInstructions}</span>}
              </div>
            ) : (
            <div>
              <span className="text-[9px] text-[#617069] uppercase font-semibold">Delivery location</span>
              <p className="font-bold text-emerald-strong truncate mt-0.5">{activeLocation?.name}</p>
              <span className="text-[10px] text-[#617069] font-medium block mt-0.5">Zone: {activeLocation?.zone}</span>
            </div>
            )}

            <div>
              <span className="text-[9px] text-[#617069] uppercase font-semibold">Delivery slot</span>
              <p className="font-bold text-emerald-strong mt-0.5">{activeSlot?.label}</p>
            </div>
          </GlassPanel>

          {/* Active client feedback review summary */}
          {order.hasReview && (
            <GlassPanel className="p-5 text-xs bg-amber-500/5 border border-amber-500/10 space-y-3 animate-fade-in">
              <h4 className="font-display font-medium text-xs text-ink-deep border-b border-emerald-deep/10 pb-2 flex items-center gap-1 font-black">
                <Star className="w-4 h-4 fill-mango-warm text-mango-warm" />
                <span>Your Dining Review</span>
              </h4>
              {reviews.filter(r => r.orderId === orderId).map((rev, revIdx) => (
                <div key={revIdx} className="space-y-1.5 text-[11px]">
                  <div className="flex items-center gap-0.5">
                    {Array.from({ length: rev.rating }).map((_, s) => (
                      <Star key={s} className="w-3.5 h-3.5 fill-mango-warm text-mango-warm" />
                    ))}
                    {Array.from({ length: 5 - rev.rating }).map((_, s) => (
                      <Star key={s} className="w-3.5 h-3.5 text-neutral-300" />
                    ))}
                  </div>
                  {rev.comment && (
                    <p className="text-muted-grey italic leading-relaxed">"{rev.comment}"</p>
                  )}
                  <p className="text-[9px] text-muted-grey uppercase font-bold">
                    Submitted: {new Date(rev.createdAt).toLocaleDateString()}
                  </p>
                </div>
              ))}
            </GlassPanel>
          )}

          {/* Core contextual actions footer block */}
          <div className="flex flex-col gap-3">
            {['DELIVERED', 'CONFIRMED'].includes(order.status) && !order.hasReview && (
              <button
                onClick={() => navigateTo(`/orders/${orderId}/review`)}
                className="w-full py-3.5 bg-mango-warm hover:bg-amber-400 text-emerald-strong font-black text-xs rounded-xl transition cursor-pointer text-center flex items-center justify-center gap-1 shadow-sm"
                id="review_timeline_trigger"
              >
                <MessageSquare className="w-4 h-4 text-emerald-strong" />
                <span>Write a review</span>
              </button>
            )}

            {order.status === 'PENDING_PAYMENT' && (
              <button
                onClick={handleResumePayment}
                className="w-full py-3.5 bg-mango-warm hover:bg-amber-400 text-emerald-strong font-black text-xs rounded-xl transition cursor-pointer text-center flex items-center justify-center gap-1 shadow-sm"
                id="resume_payment_trigger"
              >
                <CreditCard className="w-4 h-4 text-emerald-strong" />
                <span>Pay securely</span>
              </button>
            )}

            {['CANCELLED', 'REFUNDED'].indexOf(order.status) === -1 && !order.hasEscalation && (
              <button
                onClick={() => navigateTo(`/orders/${orderId}/escalate`)}
                className="w-full py-3 bg-red-50 hover:bg-red-100 text-danger border border-red-200 font-bold text-xs rounded-xl transition cursor-pointer text-center flex items-center justify-center gap-1"
                id="escalation_trigger_active"
              >
                <AlertTriangle className="w-4 h-4" />
                <span>Report an issue</span>
              </button>
            )}

            {/* Customer cancellation is handled through support because the backend has no customer cancel endpoint. */}
            {['PENDING_PAYMENT', 'PAID', 'ACCEPTED'].includes(order.status) && (
              <button
                onClick={() => setShowCancelModal(true)}
                className="w-full py-3 bg-neutral-100/50 hover:bg-neutral-200 text-neutral-500 font-bold text-xs rounded-xl transition cursor-pointer text-center flex items-center justify-center gap-1"
              >
                <span>Cancel order</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Cancellation support modal */}
      {showCancelModal && (
        <dialog open className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-transparent backdrop:bg-black/85 backdrop:backdrop-blur-xs m-auto outline-none w-full h-full animate-fade-in">
          <div className="bg-white rounded-3xl p-6 md:p-8 max-w-sm w-full border border-neutral-200 shadow-2xl flex flex-col gap-6 relative shadow-emerald-deep/5">
            <h3 className="font-display font-black text-xl text-emerald-strong text-center">Need cancellation help?</h3>
            <p className="text-xs text-muted-grey text-center leading-relaxed">
              Customer cancellation is handled by support for order {order.orderNumber}. We will prefill the order context on the issue form.
            </p>
            <div className="flex flex-col gap-3">
              <button
                onClick={handleCancelOrder}
                className="w-full py-3.5 bg-danger hover:bg-red-700 text-white font-bold text-xs rounded-xl transition cursor-pointer shadow-sm"
              >
                Open Support Form
              </button>
              <button
                onClick={() => setShowCancelModal(false)}
                className="w-full py-3.5 bg-neutral-100 hover:bg-neutral-200 text-emerald-strong font-bold text-xs rounded-xl transition cursor-pointer"
              >
                No, Keep It
              </button>
            </div>
          </div>
        </dialog>
      )}
    </AppShell>
  );
};
