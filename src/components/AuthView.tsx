import React, { useState } from 'react';
import { useMealDirect, isEmailUnconfirmedError } from '../store';
import { AppShell, GlassPanel, Currency } from './CommonUI';
import { LogIn, UserPlus, AlertCircle, MailCheck, KeyRound, ArrowLeft, Eye, EyeOff } from 'lucide-react';
import { readCampusLinkFromUrl } from '../utils/analytics';
import { isRegistrationFormValid, isValidEmail, isValidPassword, REGISTRATION_DECLARATION_TEXT, type RegistrationFormData } from '../utils/registrationValidation';

export const AuthView: React.FC = () => {
  const { signIn, signUp, requestPasswordReset, resendConfirmation } = useMealDirect();
  // Visitors arriving on a ?campus= link are new students, so open on Sign Up.
  const [isLogin, setIsLogin] = useState(() => !readCampusLinkFromUrl());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showRegistrationPassword, setShowRegistrationPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // When set, the account exists but the email hasn't been confirmed yet — show a
  // "check your email app" prompt instead of the sign-in form.
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  // Forgot-password flow: `isReset` swaps the form for the "enter your email" panel;
  // `resetSentEmail` (once set) swaps that for the "check your inbox" confirmation.
  const [isReset, setIsReset] = useState(false);
  const [resetSentEmail, setResetSentEmail] = useState<string | null>(null);
  // Resend-confirmation state for the "confirm your email" screen.
  const [isResending, setIsResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [registration, setRegistration] = useState<RegistrationFormData>({
    firstName: '', lastName: '', email: '', phone: '', gender: '', password: '', confirmPassword: '', confirmedAccuracy: false,
  });
  const registrationValid = isRegistrationFormValid(registration);
  const updateRegistration = <K extends keyof RegistrationFormData>(field: K, value: RegistrationFormData[K]) => {
    setRegistration(current => ({ ...current, [field]: value }));
  };

  const handleResendConfirmation = async () => {
    if (!pendingEmail) return;
    setError(null);
    setIsResending(true);
    try {
      await resendConfirmation(pendingEmail);
      setResent(true);
    } catch (err: any) {
      setError(err.message || 'Could not resend the confirmation email');
    } finally {
      setIsResending(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);
    try {
      await requestPasswordReset(email);
      setResetSentEmail(email);
    } catch (err: any) {
      setError(err.message || 'Could not send reset email');
    } finally {
      setIsLoading(false);
    }
  };

  const backToSignIn = () => {
    setIsReset(false);
    setResetSentEmail(null);
    setIsLogin(true);
    setPassword('');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!isLogin) {
      if (!registrationValid) return;
      setIsLoading(true);
      try {
        const result = await signUp(registration.email.trim(), registration.password);
        if (result.needsConfirmation) {
          setPendingEmail(registration.email.trim());
        }
      } catch (err: any) {
        setError(err.message || 'Could not create your account. Please try again.');
      } finally {
        setIsLoading(false);
      }
      return;
    }
    setIsLoading(true);

    try {
      if (isLogin) {
        await signIn(email, password);
      }
    } catch (err: any) {
      // A sign-in against an unconfirmed account also lands here — route it to the
      // confirmation prompt rather than showing the raw "Email not confirmed" error.
      if (isEmailUnconfirmedError(err?.message)) {
        setPendingEmail(email);
      } else {
        setError(err.message || 'Authentication failed');
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (pendingEmail) {
    return (
      <div className="min-h-screen bg-canvas-ivory flex items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <GlassPanel className="p-6 md:p-8 text-center flex flex-col items-center gap-5">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl bg-emerald-deep/10 text-emerald-deep">
              <MailCheck className="w-8 h-8" />
            </div>
            <div>
              <h2 className="font-display font-black text-xl text-emerald-strong">Confirm your email</h2>
              <p className="text-muted-grey text-sm mt-2 leading-relaxed">
                We sent a confirmation link to <strong className="text-ink-deep break-all">{pendingEmail}</strong>.
                Open your email app and tap the link to activate your account, then come back and sign in.
              </p>
            </div>
            <div className="text-[11px] text-muted-grey bg-neutral-50 border border-neutral-100 rounded-xl px-3 py-2.5 leading-relaxed">
              Can’t find it? Check your <strong>Spam / Promotions</strong> folder. The link can take a minute to arrive.
            </div>

            {error && (
              <div className="w-full p-3 bg-danger/10 border border-danger/20 text-xs text-danger font-semibold rounded-2xl flex items-start gap-2.5 text-left animate-fade-in">
                <AlertCircle className="w-5 h-5 text-danger shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {resent ? (
              <div className="w-full text-xs text-emerald-deep font-semibold bg-emerald-deep/10 border border-emerald-deep/20 rounded-2xl px-3 py-2.5">
                If an account needs confirming, we’ve sent a fresh link.
              </div>
            ) : (
              <button
                type="button"
                onClick={handleResendConfirmation}
                disabled={isResending}
                className="text-xs font-bold text-emerald-deep hover:underline focus-visible:outline-none cursor-pointer disabled:opacity-60"
              >
                {isResending ? 'Resending…' : "Didn’t get it? Resend confirmation email"}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setPendingEmail(null);
                setIsLogin(true);
                setPassword('');
                setError(null);
                setResent(false);
              }}
              className="w-full flex items-center justify-center gap-2 bg-emerald-deep hover:bg-emerald-strong text-white font-bold py-3.5 px-4 rounded-xl shadow-lg shadow-emerald-deep/25 transition-all active:scale-[0.98] cursor-pointer"
            >
              <LogIn className="w-5 h-5" />
              Back to Sign In
            </button>
          </GlassPanel>
        </div>
      </div>
    );
  }

  // Password reset — link sent. Opening the emailed link returns the user to
  // /auth/callback, where ResetPasswordView (driven by store.passwordRecovery)
  // lets them choose a new password.
  if (resetSentEmail) {
    return (
      <div className="min-h-screen bg-canvas-ivory flex items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <GlassPanel className="p-6 md:p-8 text-center flex flex-col items-center gap-5">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl bg-emerald-deep/10 text-emerald-deep">
              <MailCheck className="w-8 h-8" />
            </div>
            <div>
              <h2 className="font-display font-black text-xl text-emerald-strong">Check your email</h2>
              <p className="text-muted-grey text-sm mt-2 leading-relaxed">
                If an account exists for <strong className="text-ink-deep break-all">{resetSentEmail}</strong>,
                we’ve sent a password reset link. Open it to choose a new password, then come back and sign in.
              </p>
            </div>
            <div className="text-[11px] text-muted-grey bg-neutral-50 border border-neutral-100 rounded-xl px-3 py-2.5 leading-relaxed">
              Can’t find it? Check your <strong>Spam / Promotions</strong> folder. The link can take a minute to arrive.
            </div>
            <button
              type="button"
              onClick={backToSignIn}
              className="w-full flex items-center justify-center gap-2 bg-emerald-deep hover:bg-emerald-strong text-white font-bold py-3.5 px-4 rounded-xl shadow-lg shadow-emerald-deep/25 transition-all active:scale-[0.98] cursor-pointer"
            >
              <LogIn className="w-5 h-5" />
              Back to Sign In
            </button>
          </GlassPanel>
        </div>
      </div>
    );
  }

  // Password reset — request form (enter email).
  if (isReset) {
    return (
      <div className="min-h-screen bg-canvas-ivory flex items-center justify-center p-4">
        <div className="w-full max-w-sm">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl bg-emerald-deep mb-4 shadow-xl shadow-emerald-deep/20 text-white">
              <KeyRound className="w-8 h-8" />
            </div>
            <h1 className="font-display font-black text-3xl text-emerald-strong">Reset Password</h1>
            <p className="text-muted-grey text-sm mt-2">We’ll email you a secure reset link</p>
          </div>

          <GlassPanel className="p-6 md:p-8">
            {error && (
              <div className="mb-6 p-4 bg-danger/10 border border-danger/20 text-xs text-danger font-semibold rounded-2xl flex items-start gap-2.5 animate-fade-in">
                <AlertCircle className="w-5 h-5 text-danger shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleReset} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Email Address</label>
                <input
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep"
                  placeholder="you@example.com"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full flex items-center justify-center gap-2 bg-emerald-deep hover:bg-emerald-strong text-white font-bold py-3.5 px-4 rounded-xl shadow-lg shadow-emerald-deep/25 transition-all active:scale-[0.98] mt-2 disabled:opacity-70"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    <KeyRound className="w-5 h-5" />
                    Send Reset Link
                  </>
                )}
              </button>
            </form>

            <div className="mt-6 text-center text-xs">
              <button
                type="button"
                onClick={backToSignIn}
                className="inline-flex items-center gap-1.5 font-bold text-emerald-deep hover:underline focus-visible:outline-none cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to Sign In
              </button>
            </div>
          </GlassPanel>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas-ivory flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl bg-emerald-deep mb-4 shadow-xl shadow-emerald-deep/20 overflow-hidden">
            <img src="/logo.png" alt="Meal Direct" className="w-full h-full object-contain p-2" />
          </div>
          <h1 className="font-display font-black text-3xl text-emerald-strong">Meal Direct</h1>
          <p className="text-muted-grey text-sm mt-2">Premium Campus Dining Delivery</p>
        </div>

        <GlassPanel className="p-6 md:p-8">
          <h2 className="font-display font-bold text-xl mb-6 text-ink-deep">
            {isLogin ? 'Sign In to your account' : 'Create an account'}
          </h2>

          {error && (
             <div className="mb-6 p-4 bg-danger/10 border border-danger/20 text-xs text-danger font-semibold rounded-2xl flex items-start gap-2.5 animate-fade-in">
             <AlertCircle className="w-5 h-5 text-danger shrink-0" />
             <span>{error}</span>
           </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {!isLogin && <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {(['firstName', 'lastName'] as const).map((field) => (
                  <div key={field}>
                    <label htmlFor={field} className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">{field === 'firstName' ? 'First Name' : 'Last Name'}</label>
                    <input id={field} autoComplete={field === 'firstName' ? 'given-name' : 'family-name'} value={registration[field]} onChange={e => updateRegistration(field, e.target.value)} className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep" required />
                  </div>
                ))}
              </div>
              <div>
                <label htmlFor="signup-email" className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Email Address</label>
                <input id="signup-email" type="email" autoComplete="email" value={registration.email} onChange={e => updateRegistration('email', e.target.value)} className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep" placeholder="you@example.com" required aria-describedby="signup-email-help" />
                {registration.email && !isValidEmail(registration.email) && <p id="signup-email-help" className="mt-1.5 text-xs text-danger">Enter a valid email address.</p>}
              </div>
              <div>
                <label htmlFor="signup-phone" className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Phone Number</label>
                <input id="signup-phone" type="tel" autoComplete="tel" value={registration.phone} onChange={e => updateRegistration('phone', e.target.value)} className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep" required />
                {registration.phone && registration.phone.replace(/\D/g, '').length < 7 && <p className="mt-1.5 text-xs text-danger">Enter a valid phone number.</p>}
              </div>
              <fieldset>
                <legend className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Gender</legend>
                <div className="flex gap-5">
                  {(['Male', 'Female'] as const).map(gender => <label key={gender} className="inline-flex min-h-11 items-center gap-2 text-sm text-ink-deep cursor-pointer"><input type="radio" name="gender" value={gender} checked={registration.gender === gender} onChange={() => updateRegistration('gender', gender)} required className="w-5 h-5 accent-emerald-deep" />{gender}</label>)}
                </div>
              </fieldset>
              <div>
                <label htmlFor="signup-password" className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Password</label>
                <div className="relative">
                  <input id="signup-password" type={showRegistrationPassword ? 'text' : 'password'} autoComplete="new-password" value={registration.password} onChange={e => updateRegistration('password', e.target.value)} className="w-full px-4 py-3 pr-12 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep" placeholder="At least 8 characters" required minLength={8} />
                  <button type="button" onClick={() => setShowRegistrationPassword(value => !value)} aria-label={showRegistrationPassword ? 'Hide password' : 'Show password'} aria-pressed={showRegistrationPassword} className="absolute inset-y-0 right-0 flex items-center px-4 text-muted-grey hover:text-emerald-deep">
                    {showRegistrationPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                {registration.password && !isValidPassword(registration.password) && <p className="mt-1.5 text-xs text-danger">Password must be at least 8 characters.</p>}
              </div>
              <div>
                <label htmlFor="signup-confirm-password" className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Confirm Password</label>
                <div className="relative">
                  <input id="signup-confirm-password" type={showConfirmPassword ? 'text' : 'password'} autoComplete="new-password" value={registration.confirmPassword} onChange={e => updateRegistration('confirmPassword', e.target.value)} className="w-full px-4 py-3 pr-12 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep" required />
                  <button type="button" onClick={() => setShowConfirmPassword(value => !value)} aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'} aria-pressed={showConfirmPassword} className="absolute inset-y-0 right-0 flex items-center px-4 text-muted-grey hover:text-emerald-deep">
                    {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                {registration.confirmPassword && registration.confirmPassword !== registration.password && <p className="mt-1.5 text-xs text-danger">Passwords do not match.</p>}
              </div>
              <label className="flex min-h-12 items-start gap-3 rounded-xl border border-emerald-deep/15 bg-emerald-deep/5 p-3 text-sm leading-relaxed text-ink-deep cursor-pointer">
                <input type="checkbox" checked={registration.confirmedAccuracy} onChange={e => updateRegistration('confirmedAccuracy', e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-emerald-deep" />
                <span>{REGISTRATION_DECLARATION_TEXT}</span>
              </label>
            </>}
            <div>
              {isLogin && <label className="block text-xs font-bold text-muted-grey mb-1.5 uppercase tracking-wide">Email Address</label>}
              {isLogin &&
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep"
                placeholder="you@example.com"
                required
              />}
            </div>

            {isLogin && <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-muted-grey uppercase tracking-wide">Password</label>
                {isLogin && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsReset(true);
                      setError(null);
                    }}
                    className="text-xs font-bold text-emerald-deep hover:underline focus-visible:outline-none cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="w-full px-4 py-3 bg-white border border-emerald-deep/15 rounded-xl font-medium text-sm focus:ring-2 focus:ring-emerald-deep focus:border-transparent outline-none transition-all text-ink-deep"
                placeholder="••••••••"
                required
              />
            </div>}

            <button
              type="submit"
              disabled={isLoading || (!isLogin && !registrationValid)}
              className={`w-full flex items-center justify-center gap-2 font-bold py-3.5 px-4 rounded-xl transition-all mt-2 ${isLogin || registrationValid ? 'bg-emerald-deep hover:bg-emerald-strong text-white shadow-lg shadow-emerald-deep/25 active:scale-[0.98] cursor-pointer' : 'bg-emerald-deep/30 text-white/80 shadow-none cursor-not-allowed'}`}
            >
              {isLoading ? (
                <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : isLogin ? (
                <>
                  <LogIn className="w-5 h-5" />
                  Sign In
                </>
              ) : (
                <>
                  <UserPlus className="w-5 h-5" />
                  Create Account
                </>
              )}
            </button>
          </form>

          <div className="mt-6 text-center text-xs">
            <span className="text-muted-grey">
              {isLogin ? "Don't have an account?" : "Already have an account?"}
            </span>
            <button
              type="button"
              onClick={() => {
                setIsLogin(!isLogin);
                setError(null);
                setRegistration({ firstName: '', lastName: '', email: '', phone: '', gender: '', password: '', confirmPassword: '', confirmedAccuracy: false });
              }}
              className="ml-1.5 font-bold text-emerald-deep hover:underline focus-visible:outline-none cursor-pointer"
            >
              {isLogin ? 'Sign Up' : 'Sign In'}
            </button>
          </div>
        </GlassPanel>
      </div>
    </div>
  );
};
