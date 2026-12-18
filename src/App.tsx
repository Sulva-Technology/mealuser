/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AnimatePresence, motion } from "motion/react";
import React, { Suspense } from "react";
import { AuthView } from "./components/AuthView";
import { ChatPanel } from "./components/ChatPanel";
import { CheckoutView } from "./components/CheckoutView";
import { HomeView } from "./components/HomeView";
import { OrderDetailView } from "./components/OrderDetailView";
import { OrdersView } from "./components/OrdersView";
import { PaymentStatusView } from "./components/PaymentStatusView";
import { PushToaster } from "./components/PushToaster";
import { Receipt } from "./components/Receipt";
import { ResetPasswordView } from "./components/ResetPasswordView";
import { MealDirectProvider, useMealDirect } from "./store";
import {
	WHATSAPP_LINK_ERROR_KEY,
	clearPendingWhatsAppCode,
	extractWhatsAppCodeFromHash,
	readPendingWhatsAppCode,
	rememberPendingWhatsAppCode,
} from "./utils/whatsapp";
import {
	clearPendingAuthorization,
	extractAuthorizationId,
	readPendingAuthorization,
	rememberPendingAuthorization,
} from "./utils/aiConnect";

const CartView = React.lazy(() => import("./components/CartView").then(module => ({ default: module.CartView })));
const AiAssistantsView = React.lazy(() => import("./components/AiAssistantsView").then(module => ({ default: module.AiAssistantsView })));
const OAuthConsentView = React.lazy(() => import("./components/OAuthConsentView").then(module => ({ default: module.OAuthConsentView })));
const WhatsAppView = React.lazy(() => import("./components/WhatsAppView").then(module => ({ default: module.WhatsAppView })));
const NotificationsView = React.lazy(() => import("./components/NotificationsView").then(module => ({ default: module.NotificationsView })));
const OfflineView = React.lazy(() => import("./components/OfflineView").then(module => ({ default: module.OfflineView })));
const OnboardingView = React.lazy(() => import("./components/OnboardingView").then(module => ({ default: module.OnboardingView })));
const ProfileView = React.lazy(() => import("./components/ProfileView").then(module => ({ default: module.ProfileView })));
const WalletView = React.lazy(() => import("./components/WalletView").then(module => ({ default: module.WalletView })));
const VendorDetailView = React.lazy(() => import("./components/VendorDetailView").then(module => ({ default: module.VendorDetailView })));
const VendorsView = React.lazy(() => import("./components/VendorsView").then(module => ({ default: module.VendorsView })));

const RouteFallback = () => (
	<div className="h-full w-full flex items-center justify-center p-8">
		<div className="w-8 h-8 border-2 border-emerald-deep/20 border-t-emerald-deep rounded-full animate-spin" />
	</div>
);

const RouteDispatcher: React.FC = () => {
	const { router, user, passwordRecovery, navigateTo } = useMealDirect();
	const { path, params } = router;
	const [pendingAuthorization, setPendingAuthorization] = React.useState<string | undefined>(() => {
		const fromUrl = extractAuthorizationId(window.location.pathname, window.location.search);
		if (fromUrl) rememberPendingAuthorization(window.sessionStorage, fromUrl);
		return fromUrl ?? readPendingAuthorization(window.sessionStorage);
	});
	const finishAuthorization = React.useCallback(() => {
		clearPendingAuthorization(window.sessionStorage);
		setPendingAuthorization(undefined);
		if (window.location.pathname !== "/") {
			window.history.replaceState(null, "", "/#/home");
			navigateTo("/home");
		}
	}, [navigateTo]);

	const renderRoute = () => {
		// Password-reset landing (opened via the emailed Supabase link): show the
		// choose-a-new-password flow. Takes precedence over the auth guard since the
		// user isn't signed in yet.
		if (passwordRecovery) {
			return <ResetPasswordView />;
		}

		// Auth check guard: redirect unauthenticated users to login
		if (!user) {
			return <AuthView />;
		}

		// Onboard check guard: redirect onboard pending students to onboarding
		if (user && !user.isOnboarded && path !== "/onboarding") {
			return <OnboardingView />;
		}

		// An AI app (ChatGPT, Claude, ...) is asking to connect: show the consent screen once the
		// customer is signed in and onboarded (ordering needs a campus).
		if (pendingAuthorization && user.isOnboarded) {
			return (
				<OAuthConsentView
					authorizationId={pendingAuthorization}
					onDone={finishAuthorization}
				/>
			);
		}

		// Hash SPA routing map
		switch (path) {
			case "/":
				return <HomeView />;
			case "/onboarding":
				return <OnboardingView />;
			case "/home":
				return <HomeView />;
			case "/vendors":
				return <VendorsView />;
			case "/cart":
				return <CartView />;
			case "/checkout":
				return <CheckoutView />;
			case "/orders":
				return <OrdersView />;
			case "/notifications":
				return <NotificationsView />;
			case "/profile":
				return <ProfileView />;
			case "/wallet":
				return <WalletView />;
			case "/whatsapp":
				return <WhatsAppView />;
			case "/ai-assistants":
				return <AiAssistantsView />;
			case "/offline":
				return <OfflineView />;
			default:
				// Dynamic routing switches
				if (path.startsWith("/vendors/") && params.vendorId) {
					return <VendorDetailView vendorId={params.vendorId} />;
				}
				if (path.startsWith("/payment/status/") && params.orderId) {
					return <PaymentStatusView orderId={params.orderId} />;
				}
				if (path.startsWith("/orders/") && params.orderId) {
					if (params.action === "receipt") {
						return <Receipt orderId={params.orderId} />;
					}
					return <OrderDetailView orderId={params.orderId} />;
				}

				// Fallback
				return <HomeView />;
		}
	};

	return (
		<AnimatePresence mode="wait">
			<motion.div
				key={path}
				initial={{ opacity: 0, y: 15 }}
				animate={{ opacity: 1, y: 0 }}
				exit={{ opacity: 0, y: -15 }}
				transition={{ duration: 0.2, ease: "easeOut" }}
				className="h-full w-full"
			>
				<Suspense fallback={<RouteFallback />}>
					{renderRoute()}
				</Suspense>
			</motion.div>
		</AnimatePresence>
	);
};

// The WhatsApp bot's welcome link carries the link code (#/whatsapp?code=...). Remember it
// straight away (sign-up and onboarding replace the URL), then link the number as soon as the
// customer is signed in and onboarded.
const WhatsAppLinkCapture: React.FC = () => {
	const { user, linkWhatsApp, navigateTo } = useMealDirect();
	const linking = React.useRef(false);

	React.useEffect(() => {
		const code = extractWhatsAppCodeFromHash(window.location.hash);
		if (code) rememberPendingWhatsAppCode(window.localStorage, code);
	}, []);

	React.useEffect(() => {
		if (!user || !user.isOnboarded || linking.current) return;
		const code = readPendingWhatsAppCode(window.localStorage);
		if (!code) return;
		linking.current = true;
		clearPendingWhatsAppCode(window.localStorage);
		linkWhatsApp(code)
			.catch((e: any) => {
				window.sessionStorage.setItem(
					WHATSAPP_LINK_ERROR_KEY,
					e?.message || "That link has expired. Message MealDirect on WhatsApp for a new one.",
				);
			})
			.finally(() => {
				linking.current = false;
				navigateTo("/whatsapp");
				window.dispatchEvent(new Event("md:whatsapp-link-attempted"));
			});
	}, [user, linkWhatsApp, navigateTo]);

	return null;
};

// A chat push opens /?chat=<batchId>. Show that batch's chat once the customer is signed in.
const DeepLinkChat: React.FC = () => {
	const { user } = useMealDirect();
	const [batchId, setBatchId] = React.useState<string | null>(() =>
		new URLSearchParams(window.location.search).get("chat"),
	);

	if (!user || !batchId) return null;

	const close = () => {
		const url = new URL(window.location.href);
		url.searchParams.delete("chat");
		window.history.replaceState(null, "", url.pathname + url.search + url.hash);
		setBatchId(null);
	};

	return <ChatPanel batchId={batchId} onClose={close} />;
};

export default function App() {
	React.useEffect(() => {
		const handleTouch = (e: TouchEvent | MouseEvent) => {
			// Find closest button or elements representing interactive roles
			const target = e.target as HTMLElement;
			const button = target.closest('button, a, [role="button"]');
			if (button) {
				if (navigator.vibrate) {
					// Subtle tap haptic
					navigator.vibrate(10);
				}
			}
		};

		// Use touchstart to provide immediate haptic feedback before the click completes
		document.addEventListener("touchstart", handleTouch as EventListener, {
			passive: true,
		});

		return () => {
			document.removeEventListener("touchstart", handleTouch as EventListener);
		};
	}, []);

	return (
		<MealDirectProvider>
			<RouteDispatcher />
			<DeepLinkChat />
			<WhatsAppLinkCapture />
			<PushToaster />
		</MealDirectProvider>
	);
}
