import React, { useCallback, useEffect, useState } from 'react';
import { Bot, CheckCircle2, ShieldCheck } from 'lucide-react';
import { apiRequest, useMealDirect } from '../store';
import { GlassPanel } from './CommonUI';
import { describeScopes, safeRedirectUrl } from '../utils/aiConnect';

type ConsentDetails =
  | {
      status: 'needs_consent';
      authorizationId: string;
      client: { id: string; name: string; uri: string | null; logoUri: string | null };
      scopes: string[];
      redirectUri: string;
    }
  | { status: 'redirect'; redirectUrl: string };

const CAN_DO = [
  'Show you vendors, menus and prices',
  'Price an order and place it after you say yes',
  'Create payment links, or pay from your wallet when you choose it',
  'Track your orders and report problems'
];

/**
 * "Allow ChatGPT to use your MealDirect account?" Supabase Auth sends the customer here during
 * an AI app's OAuth sign-in. Approving sends the browser back to the AI app with a one-time code.
 */
export const OAuthConsentView: React.FC<{ authorizationId: string; onDone: () => void }> = ({
  authorizationId,
  onDone
}) => {
  const { user } = useMealDirect();
  const [details, setDetails] = useState<ConsentDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [leaving, setLeaving] = useState(false);

  const goTo = useCallback(
    (target: unknown) => {
      const url = safeRedirectUrl(target);
      if (!url) {
        setError('Something went wrong sending you back. Start connecting again from your AI app.');
        return;
      }
      setLeaving(true);
      onDone();
      window.location.assign(url);
    },
    [onDone]
  );

  useEffect(() => {
    let cancelled = false;
    apiRequest(`/oauth/authorizations/${encodeURIComponent(authorizationId)}`)
      .then((data: ConsentDetails) => {
        if (cancelled) return;
        if (data.status === 'redirect') {
          goTo(data.redirectUrl);
          return;
        }
        setDetails(data);
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || 'This connection request could not be loaded.');
      });
    return () => {
      cancelled = true;
    };
  }, [authorizationId, goTo]);

  const decide = async (action: 'approve' | 'deny') => {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      const result = await apiRequest(
        `/oauth/authorizations/${encodeURIComponent(authorizationId)}/consent`,
        'POST',
        { action }
      );
      goTo(result?.redirectUrl);
    } catch (e: any) {
      setError(e?.message || 'Could not save your choice. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const appName = details?.status === 'needs_consent' ? details.client.name : 'This app';

  return (
    <div className="min-h-full w-full flex items-center justify-center p-4 py-10">
      <GlassPanel className="w-full max-w-md p-6">
        {leaving ? (
          <div className="text-center py-6" role="status">
            <CheckCircle2 className="w-10 h-10 text-emerald-deep mx-auto mb-3" />
            <p className="text-sm font-bold text-emerald-strong">Taking you back…</p>
          </div>
        ) : error && !details ? (
          <div className="text-center py-4">
            <p role="alert" className="text-sm text-red-700 mb-4">{error}</p>
            <button
              onClick={onDone}
              className="text-xs font-bold text-emerald-deep underline cursor-pointer"
              id="oauth_consent_home"
            >
              Go to MealDirect
            </button>
          </div>
        ) : !details || details.status !== 'needs_consent' ? (
          <div className="flex justify-center py-10">
            <div className="w-8 h-8 border-2 border-emerald-deep/20 border-t-emerald-deep rounded-full animate-spin" />
          </div>
        ) : (
          <>
            <div className="flex items-center gap-3 mb-5">
              <div className="w-12 h-12 rounded-2xl bg-emerald-deep/10 text-emerald-deep flex items-center justify-center shrink-0 overflow-hidden">
                {details.client.logoUri ? (
                  <img src={details.client.logoUri} alt="" className="w-full h-full object-cover" />
                ) : (
                  <Bot className="w-6 h-6" />
                )}
              </div>
              <div className="min-w-0">
                <h1 className="font-display font-bold text-lg text-emerald-strong leading-tight">
                  Connect {appName} to MealDirect?
                </h1>
                {details.client.uri && (
                  <p className="text-[11px] text-muted-grey truncate">{details.client.uri}</p>
                )}
              </div>
            </div>

            <p className="text-xs text-muted-grey mb-3 leading-relaxed">
              {appName} will be able to order food for{' '}
              <span className="font-bold text-emerald-strong">{user?.email ?? 'your account'}</span>. It
              can:
            </p>
            <ul className="text-xs text-emerald-strong space-y-1.5 mb-4 pl-4 list-disc">
              {CAN_DO.map((line) => (
                <li key={line}>{line}</li>
              ))}
              {describeScopes(details.scopes).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>

            <div className="flex items-start gap-2 rounded-xl bg-emerald-deep/5 border border-emerald-deep/15 p-3 mb-5">
              <ShieldCheck className="w-4 h-4 text-emerald-deep shrink-0 mt-0.5" />
              <p className="text-[11px] text-emerald-strong leading-relaxed">
                It never sees your password or card details. It asks you before placing an order. You
                can disconnect it from the AI app at any time.
              </p>
            </div>

            {error && (
              <div role="alert" className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700 mb-4">
                {error}
              </div>
            )}

            <div className="flex gap-2">
              <button
                onClick={() => decide('deny')}
                disabled={busy !== null}
                className="flex-1 py-3 rounded-xl border border-[#10231C]/10 text-sm font-bold text-emerald-strong cursor-pointer disabled:opacity-50"
                id="oauth_consent_deny"
              >
                {busy === 'deny' ? 'Cancelling…' : 'Cancel'}
              </button>
              <button
                onClick={() => decide('approve')}
                disabled={busy !== null}
                className="flex-1 py-3 rounded-xl bg-emerald-deep text-white text-sm font-bold cursor-pointer disabled:opacity-50"
                id="oauth_consent_approve"
              >
                {busy === 'approve' ? 'Connecting…' : 'Allow'}
              </button>
            </div>
          </>
        )}
      </GlassPanel>
    </div>
  );
};
