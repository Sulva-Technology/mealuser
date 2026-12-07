import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Link2Off, MessageCircle } from 'lucide-react';
import { useMealDirect } from '../store';
import { AppShell, GlassPanel } from './CommonUI';
import { LoadingSkeleton } from './LoadingSkeleton';
import type { WhatsAppLinkStatus } from '../types';
import {
  WHATSAPP_LINK_ERROR_KEY,
  formatWhatsAppCodeInput,
  isCompleteWhatsAppCode
} from '../utils/whatsapp';

export const WhatsAppView: React.FC = () => {
  const { getWhatsAppLink, linkWhatsApp, unlinkWhatsApp, navigateTo } = useMealDirect();

  const [status, setStatus] = useState<WhatsAppLinkStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    const result = await getWhatsAppLink();
    setStatus(result);
    setLoadFailed(result === null);
    setLoading(false);
  }, [getWhatsAppLink]);

  // An automatic link (from the chat's sign-up link) may finish while this screen is open.
  useEffect(() => {
    const showAutoLinkResult = () => {
      const message = window.sessionStorage.getItem(WHATSAPP_LINK_ERROR_KEY);
      if (message) {
        window.sessionStorage.removeItem(WHATSAPP_LINK_ERROR_KEY);
        setError(message);
      }
    };
    const onAttempt = () => {
      showAutoLinkResult();
      void load();
    };
    showAutoLinkResult();
    window.addEventListener('md:whatsapp-link-attempted', onAttempt);
    return () => window.removeEventListener('md:whatsapp-link-attempted', onAttempt);
  }, [load]);

  useEffect(() => {
    load();
  }, [load]);

  const handleLink = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !isCompleteWhatsAppCode(code)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await linkWhatsApp(code);
      setStatus(result);
      setCode('');
      setNotice('WhatsApp linked. Say “hi” to MealDirect on WhatsApp to start ordering.');
    } catch (e: any) {
      setError(e?.message || 'Could not link WhatsApp. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlink = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await unlinkWhatsApp();
      setStatus({ linked: false });
      setConfirmUnlink(false);
      setNotice('WhatsApp unlinked. You can link it again any time.');
    } catch (e: any) {
      setError(e?.message || 'Could not unlink WhatsApp. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppShell activeTab="profile">
      <div className="max-w-2xl mx-auto pb-8">
        <button
          onClick={() => navigateTo('/profile')}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-strong mb-4 cursor-pointer hover:underline"
          id="whatsapp_back"
        >
          <ArrowLeft className="w-4 h-4" /> Back to profile
        </button>

        <h1 className="font-display font-bold text-xl text-emerald-strong mb-1 flex items-center gap-2">
          <MessageCircle className="w-5 h-5 text-emerald-deep" /> Order on WhatsApp
        </h1>
        <p className="text-xs text-muted-grey mb-5 leading-relaxed">
          Link your WhatsApp number to order food, pay, and track deliveries by chat.
        </p>

        {loading ? (
          <LoadingSkeleton.Card count={2} />
        ) : loadFailed ? (
          <GlassPanel className="p-6 text-center">
            <p className="text-sm text-muted-grey mb-3">We couldn’t check your WhatsApp link right now.</p>
            <button
              onClick={load}
              className="text-xs font-bold text-emerald-deep underline cursor-pointer"
              id="whatsapp_retry"
            >
              Try again
            </button>
          </GlassPanel>
        ) : (
          <div className="space-y-5">
            {error && (
              <div role="alert" className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700">
                {error}
              </div>
            )}
            {notice && (
              <div role="status" className="rounded-xl bg-emerald-deep/5 border border-emerald-deep/15 p-3 text-xs text-emerald-strong">
                {notice}
              </div>
            )}

            {status?.linked ? (
              <GlassPanel className="p-6">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="w-6 h-6 text-emerald-deep shrink-0" />
                  <div className="flex-1 min-w-0">
                    <h3 className="font-display font-bold text-sm text-emerald-strong">WhatsApp is linked</h3>
                    <p className="text-xs text-muted-grey mt-1">
                      Number ending in <span className="font-bold text-emerald-strong">{status.maskedNumber}</span>.
                      Message MealDirect on WhatsApp and say “hi” to order.
                    </p>
                    <ul className="text-[11px] text-muted-grey mt-3 space-y-1 list-disc pl-4">
                      <li>Order updates arrive in the same chat while you’re active.</li>
                      <li>Type “stop” in the chat to pause updates, or “help” for commands.</li>
                    </ul>
                  </div>
                </div>

                <div className="mt-5 pt-4 border-t border-[#10231C]/6">
                  {confirmUnlink ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-grey">Unlink this number?</span>
                      <button
                        onClick={handleUnlink}
                        disabled={busy}
                        className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                        id="whatsapp_unlink_confirm"
                      >
                        {busy ? 'Unlinking…' : 'Yes, unlink'}
                      </button>
                      <button
                        onClick={() => setConfirmUnlink(false)}
                        disabled={busy}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold text-emerald-strong cursor-pointer"
                      >
                        Keep it
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmUnlink(true)}
                      className="inline-flex items-center gap-1.5 text-xs font-bold text-red-600 cursor-pointer hover:underline"
                      id="whatsapp_unlink"
                    >
                      <Link2Off className="w-4 h-4" /> Unlink WhatsApp
                    </button>
                  )}
                </div>
              </GlassPanel>
            ) : (
              <>
                <GlassPanel className="p-6">
                  <h3 className="font-display font-bold text-sm text-emerald-strong mb-3">How to link</h3>
                  <ol className="text-xs text-muted-grey space-y-2 list-decimal pl-4 leading-relaxed">
                    <li>Open WhatsApp and send “hi” to MealDirect. Its reply has a link that links you automatically, or a code.</li>
                    <li>The bot replies with a code like <span className="font-bold text-emerald-strong">ABCD-2345</span>.</li>
                    <li>Enter that code below. It works for 30 minutes.</li>
                  </ol>
                </GlassPanel>

                <GlassPanel className="p-6">
                  <form onSubmit={handleLink} noValidate>
                    <label htmlFor="whatsapp_code" className="block text-xs font-bold text-emerald-strong mb-2">
                      Your code
                    </label>
                    <input
                      id="whatsapp_code"
                      value={code}
                      onChange={(e) => setCode(formatWhatsAppCodeInput(e.target.value))}
                      inputMode="text"
                      autoCapitalize="characters"
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      spellCheck={false}
                      maxLength={9}
                      placeholder="ABCD-2345"
                      className="w-full rounded-xl border border-emerald-deep/15 bg-white px-4 py-3 text-lg font-display font-bold tracking-widest text-emerald-strong outline-none focus:border-emerald-deep"
                    />
                    <button
                      type="submit"
                      disabled={busy || !isCompleteWhatsAppCode(code)}
                      className="mt-4 w-full rounded-xl bg-emerald-deep text-white text-sm font-bold py-3 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      id="whatsapp_link_submit"
                    >
                      {busy ? 'Linking…' : 'Link WhatsApp'}
                    </button>
                  </form>
                </GlassPanel>
              </>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
};
