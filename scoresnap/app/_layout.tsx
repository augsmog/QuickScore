// Start local settlement invalidation before any score-edit route can mount.
import "../src/stores/settlement-store";
import { useContestStore } from "../src/stores/contest-store";
import { AccountHandoffPanel } from '../src/ui/AccountHandoffPanel';
import { finishAccountHandoff } from '../src/services/account-handoff';
import { AppState, Platform } from "react-native";
import { ACCOUNT_HANDOFF_ENABLED, CROSS_DEVICE_SHARING_ENABLED } from "../src/config/features";
import { isAppReadyForSession } from "../src/services/onboarding-gate";
import { REAL_AUTH_CONFIGURED } from "../src/config/auth";
import { supabase } from "../src/db/supabase";
import { authLifecycle } from "../src/services/auth-lifecycle";
import { foregroundSync, rootRefresh } from "../src/services/online-client";
import { client, replayOnlineScores } from "../src/services/cross-device";
import { useOnlineStore } from "../src/stores/online-store";
import { CAPTCHA_MODE } from "../src/config/captcha";
import { TurnstileHost } from "../src/components/TurnstileHost";
import { isPublicShare } from "../src/config/public-share";
import { WEB_GUEST_ONLY, guestOnlyBlocks } from "../src/config/web-guest";
import { OFFLINE_MODE } from "../src/config/offline";
import { useEffect, useRef, useState } from "react";
import { Stack, useRouter, useSegments, useNavigationContainerRef } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View, Text, ActivityIndicator } from "react-native";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { ErrorBoundary } from "../src/ui/ErrorBoundary";
import { useOnboardingStore } from "../src/stores/onboarding-store";
import { useAuthStore } from "../src/stores/auth-store";
import { initPurchases } from "../src/services/purchases";
// AUG-817: establish the reversible pro_enabled flag from its build-time source at startup,
// before any gating runs. Default false keeps SnapScore Pro dormant / all features free.
import "../src/config/pro-membership";
import "../src/config/td-membership";
import { flushQuickSettleCompletionOutbox } from "../src/services/quick-settle-completion-sync";
import { COLORS, FONTS } from "../src/ui/theme";
import "../global.css";
import * as Sentry from '@sentry/react-native';
import Constants from 'expo-constants';
import { assertNoDefaultPii, assertReplayMask, scrubSentryEvent, scrubSentryEventCrashOnly, sentryCapture, sentryReplayMask, sentrySendDefaultPii, sentryStart } from "../src/config/sentry-privacy";
import { PostHogAppProvider, posthog } from "../src/config/posthog";
import { reportAppOpened } from "../src/services/app-opened";
import { screenNameFromSegments } from "../src/services/analytics-screen";
import { webAnalytics } from "../src/services/analytics";
import { shouldShowAccountHandoff } from "../src/services/account-handoff-screen";

SplashScreen.preventAutoHideAsync();

assertNoDefaultPii(sentrySendDefaultPii);
assertReplayMask(sentryReplayMask);

const routingInstrumentation = Sentry.reactNavigationIntegration({
  enableTimeToInitialDisplay: true,
});

// With Join by code on, Sentry is off until the telemetry privacy proof has passed, and crash-only
// after that (src/config/sentry-privacy.ts explains both).
const capture = sentryCapture(CROSS_DEVICE_SHARING_ENABLED);

const sentryStartOptions = sentryStart(
  'https://e878c1d1d9a18b64ad7ddc2f6d2b5986@o4511068999385088.ingest.us.sentry.io/4511069003776000',
  { isPublicShare, joinByCodeOn: CROSS_DEVICE_SHARING_ENABLED, isDevBuild: __DEV__, proofDsn: process.env.EXPO_PUBLIC_SENTRY_PROOF_DSN }
);

Sentry.init({
  ...sentryStartOptions,

  // Release & environment tracking
  release: Constants.expoConfig?.version
    ? `com.scoresnap.app@${Constants.expoConfig.version}`
    : undefined,
  dist: Constants.expoConfig?.ios?.buildNumber || Constants.expoConfig?.android?.versionCode?.toString(),
  environment: __DEV__ ? "development" : "production",

  sendDefaultPii: sentrySendDefaultPii,
  enableLogs: capture.enableLogs,

  // Performance tracing — capture 20% of transactions
  tracesSampleRate: capture.tracesSampleRate,
  enableAutoPerformanceTracing: capture.enableAutoPerformanceTracing,
  enableAppStartTracking: capture.enableAppStartTracking,
  enableStallTracking: capture.enableStallTracking,

  // Session Replay
  replaysSessionSampleRate: capture.replaysSessionSampleRate,
  replaysOnErrorSampleRate: capture.replaysOnErrorSampleRate,

  integrations: [
    ...(capture.replay ? [Sentry.mobileReplayIntegration(sentryReplayMask)] : []),
    ...(capture.feedback ? [Sentry.feedbackIntegration()] : []),
    ...(capture.navigation ? [routingInstrumentation] : []),
  ],

  // Filter out noise. User context keeps an id and drops email and name.
  beforeSend(event) {
    const scrubbed = capture.crashOnly ? scrubSentryEventCrashOnly(event) : scrubSentryEvent(event);
    if (__DEV__ && !scrubbed.tags?.["force_send"]) return null;
    return scrubbed;
  },

  // Breadcrumb filtering — keep navigation, user actions, network
  beforeBreadcrumb(breadcrumb) {
    if (!capture.breadcrumbs) return null;
    if (breadcrumb.category === "console" && breadcrumb.level === "debug") return null;
    return breadcrumb;
  },
});

function useProtectedRoute() {
  const hasCompletedOnboarding = useOnboardingStore(
    (s) => s.hasCompletedOnboarding
  );
  const { session, skipSignIn, isAnonymous, isInitialized, remoteUserId } = useAuthStore();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    // Public website: anything but a guest page goes back to the site's home page.
    if (guestOnlyBlocks(Platform.OS, WEB_GUEST_ONLY, segments[0])) {
      if (typeof window !== "undefined" && window.location.pathname !== "/") window.location.replace("/");
      return;
    }
    if (CROSS_DEVICE_SHARING_ENABLED && !isInitialized) return;
    if (__DEV__ && segments[0] === "dev") return;

    // In offline mode, auto-create anonymous session and skip auth
    if (OFFLINE_MODE && hasCompletedOnboarding && !session) {
      skipSignIn();
      return;
    }

    // GS-5: browser guests join without onboarding or an account.
    if (segments[0] === "join" || segments[0] === "r" || segments[0] === "p") return;

    const inOnboarding = segments[0] === "onboarding";
    const inAuth = segments[0] === "auth";

    if (CROSS_DEVICE_SHARING_ENABLED && inAuth && (!session || isAnonymous)) return;

    const ready = isAppReadyForSession({
      hasCompletedOnboarding,
      crossDeviceSharingEnabled: CROSS_DEVICE_SHARING_ENABLED,
      hasSession: !!session,
      isAnonymous,
      remoteUserId,
    });
    if (!ready && !inOnboarding) {
      router.replace("/onboarding");
    } else if (ready && !session && !inAuth && !OFFLINE_MODE) {
      router.replace("/auth/sign-in");
    } else if (ready && session && (!isAnonymous || CROSS_DEVICE_SHARING_ENABLED) && (inOnboarding || inAuth)) {
      router.replace("/");
    }
  }, [hasCompletedOnboarding, session, isAnonymous, isInitialized, remoteUserId, segments]);
}

export default Sentry.wrap(function RootLayout() {
  const ref = useNavigationContainerRef();

  useEffect(() => {
    if (ref?.current && capture.navigation) {
      routingInstrumentation.registerNavigationContainer(ref);
    }
  }, [ref]);

  const initialize = useAuthStore((s) => s.initialize);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (!CROSS_DEVICE_SHARING_ENABLED || !REAL_AUTH_CONFIGURED) return;
    const report = () => useOnlineStore.setState({ error: "Online sync paused. Your queued scores remain on this device." });
    let polling: ReturnType<typeof foregroundSync> | undefined;
    const refreshOnline = rootRefresh(async () => {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      return data.session?.user.id ?? null;
    }, () => Object.entries(useOnlineStore.getState().events).filter(([, e]) => e.membership.role === 'host').map(([id]) => id), client, replayOnlineScores);
    const refresh = async () => { if (ACCOUNT_HANDOFF_ENABLED) await finishAccountHandoff(); return refreshOnline(); };
    const lifecycle = authLifecycle(supabase.auth, initialize, report);
    const change = (state: string) => {
      polling?.stop(); polling = undefined;
      if (Platform.OS !== "web") lifecycle.change(state);
      if (state === "active") polling = foregroundSync(refresh, report);
    };
    const subscription = AppState.addEventListener("change", change);
    let actor: string | null | undefined;
    let signInRefresh: ReturnType<typeof setTimeout> | undefined;
    const auth = supabase.auth.onAuthStateChange((_event, session) => {
      const next = session?.user.id ?? null;
      if (actor !== next) {
        client.invalidate(); useOnlineStore.getState().reset();
        if (signInRefresh) clearTimeout(signInRefresh);
        // Leave Supabase's auth callback before asking it for the current session.
        if (next) signInRefresh = setTimeout(() => { void refresh().catch(report); }, 0);
      }
      actor = next;
    }).data.subscription;
    const online = () => { if (AppState.currentState === "active") void refresh().catch(report); };
    if (Platform.OS === "web") globalThis.addEventListener?.("online", online);
    change(AppState.currentState ?? "active");
    return () => { if (signInRefresh) clearTimeout(signInRefresh); subscription.remove(); auth.unsubscribe(); if (Platform.OS === "web") globalThis.removeEventListener?.("online", online); polling?.stop(); lifecycle.stop(); };
  }, [initialize]);


  const [fontsLoaded] = useFonts({
    Marcellus_400Regular: require("../assets/fonts/Marcellus_400Regular.ttf"),
    MarcellusSC_400Regular: require("../assets/fonts/MarcellusSC_400Regular.ttf"),
    SourceSans3_400Regular: require("../assets/fonts/SourceSans3_400Regular.ttf"),
    SourceSans3_500Medium: require("../assets/fonts/SourceSans3_500Medium.ttf"),
    SourceSans3_600SemiBold: require("../assets/fonts/SourceSans3_600SemiBold.ttf"),
    SourceSans3_700Bold: require("../assets/fonts/SourceSans3_700Bold.ttf"),
    SourceSans3_800ExtraBold: require("../assets/fonts/SourceSans3_800ExtraBold.ttf"),
  });

  useEffect(() => {
    initialize().catch((e) => Sentry.captureException(e, { tags: { init: "auth" } }));
    flushQuickSettleCompletionOutbox().catch((e) => Sentry.captureException(e, { tags: { init: "quick-settle-outbox" } }));
    // The guest-only website has no purchases; buying stays in the app.
    if (!(Platform.OS === "web" && WEB_GUEST_ONLY)) initPurchases().catch((e) => Sentry.captureException(e, { tags: { init: "purchases" } }));
    const t = setTimeout(() => setHydrated(true), 100);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (fontsLoaded && hydrated) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, hydrated]);

  if (!hydrated || !fontsLoaded) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: COLORS.bg,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <StatusBar style="dark" />
        <ActivityIndicator color={COLORS.accent} size="large" />
      </View>
    );
  }

  return <RootLayoutNav />;
});

function RootLayoutNav() {
  useProtectedRoute();
  const segments = useSegments();
  const reportedAppOpen = useRef(false);
  const screenName = screenNameFromSegments(segments);

  useEffect(() => {
    if (reportedAppOpen.current) return;
    reportedAppOpen.current = true;
    if (Platform.OS === "web") void webAnalytics.capture("app_opened");
    else reportAppOpened(posthog);
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") void webAnalytics.capture("screen_viewed", { screen_name: screenName });
  }, [screenName]);

  // Public website, not a guest page: show nothing of the app while the browser returns home.
  if (guestOnlyBlocks(Platform.OS, WEB_GUEST_ONLY, segments[0])) {
    return (
      <View testID="guest-only-blocked" style={{ flex: 1, backgroundColor: COLORS.bg, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Text style={{ fontFamily: FONTS.regular, fontSize: 17, lineHeight: 26, color: COLORS.text, textAlign: "center" }}>
          To join a round, open the link the organizer sent you. Everything else is in the SnapScore app.
        </Text>
      </View>
    );
  }

  return (
    <PostHogAppProvider>
      <ErrorBoundary>
        <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
        <StatusBar style="dark" />
        {CAPTCHA_MODE !== "off" && <TurnstileHost />}
        {ACCOUNT_HANDOFF_ENABLED && shouldShowAccountHandoff(segments) && <AccountHandoffPanel />}
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: COLORS.bg },
            animation: "slide_from_right",
          }}
        >
          <Stack.Screen
            name="(tabs)"
            options={{ animation: "fade" }}
          />
          <Stack.Screen
            name="onboarding"
            options={{ animation: "fade" }}
          />
          <Stack.Screen
            name="auth/sign-in"
            options={{ animation: "fade" }}
          />
          <Stack.Screen
            name="contest/new"
            options={{
              presentation: "modal",
              animation: "slide_from_bottom",
            }}
          />
          <Stack.Screen name="contest/[id]" />
          <Stack.Screen
            name="scan/index"
            options={{ presentation: "fullScreenModal" }}
          />
          <Stack.Screen
            name="scan/review"
            options={{ animation: "slide_from_right" }}
          />
          <Stack.Screen
            name="paywall"
            options={{
              presentation: "modal",
              animation: "slide_from_bottom",
            }}
          />
        </Stack>
        </View>
      </ErrorBoundary>
    </PostHogAppProvider>
  );
}
