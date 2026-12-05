import { setTdEnabled } from "../services/entitlements";

/**
 * Build-time source for the Tournament Director switch (AUG-1601, 5 Dec 2026).
 *
 * Expo inlines EXPO_PUBLIC_TD_ENABLED here at build. Default false: Tournament Director is not
 * sold, its paywall is not reachable, the multi-group and multi-round hosting controls are hidden
 * (unless the account already holds the entitlement), and with Pro also off no purchase service is
 * started. Set it true ONLY together with attaching the two Tournament Director products in App
 * Store Connect. Same pattern as src/config/pro-membership.ts; imported once at app startup.
 */
export const TD_ENABLED =
  String(process.env.EXPO_PUBLIC_TD_ENABLED ?? "false").toLowerCase() === "true";

setTdEnabled(TD_ENABLED);
