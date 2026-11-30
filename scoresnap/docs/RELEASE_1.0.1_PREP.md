# SnapScore 1.0.1 release prep (DRAFT, written 30 Nov 2026, nothing applied)

Every line below is a **draft until the owner says yes**. Nothing here changes the app, the store, Supabase or any build. Written from the repository at `d428b06`; what I could not check from the repository is stated in each section.

## 1. App Store listing text: what the web scorer adds (needs owner approval of wording, then entry in App Store Connect)

Current approved text: `docs/APP_STORE_LISTING.md` (AUG-323, 31 Oct). It says nothing about sharing a round by link. Proposed addition, to sit after "Settle up":

> **Share a round** — Send one link and the people in your group can pick their name, enter scores and watch the board from their phone's browser. They do not need the app or an account.

Proposed "What's New" for 1.0.1 (draft):

> Share a round with a link: players without the app can score from a browser. Flag a score you disagree with, and reopen a finished round for an hour to fix a mistake.

Not claimed, on purpose: anything about money moving (the approved text already says the app never touches money), speed, or number of players on the web. Character counts for the store fields are not checked here.

## 2. Privacy label and policy: what looks different (needs owner approval, then entry in App Store Connect)

Existing drafts: `docs/app-store-privacy-labels.md` (5 Nov) and `docs/privacy-policy.md` (12 Nov), both "from code" and both written before web guests.

What web guests are, from the code and the journey checks:
- A guest gets an anonymous session (no email, no name typed by default) and picks one of the round's existing player names. The pick and the scores they enter are stored in the round.
- Guest pages load no payment code and no analytics, and nothing from outside the site and its backend (the journey fails if either comes back: AUG-1777 `cd7f2da2`).
- Sentry is already off on public shared pages per the current policy text; I did not re-check the guest bundle for it beyond the journey's checks.

Likely effect on the label: no new data type (scores and player names are already under User Content; the anonymous user id is already under Identifiers). **Confirm before saying "no change"**: the label drafts also say Sentry replay and trace sampling are on in the app, while the branch adds a crash-report privacy filter (`src/config/sentry-privacy.ts`); that row needs a re-read against the final build. Add one sentence to the policy for web guests (what a guest's session stores, and how long). I have not drafted policy text: it is a legal page and AUG-1639 (one legal entity) is still open.

## 3. Google sign-in: what is ready and what is not (needs the owner's Google and Expo steps)

Ready in code: the one-time-code exchange, a fresh nonce, clear cancel and failure messages, and the button hidden when the build has no client id (`src/config/google-sign-in.ts`, `app/auth/sign-in.tsx`).

Not set anywhere in the repository: `EXPO_PUBLIC_GOOGLE_CLIENT_ID`. No `eas.json` profile has it, so **the next build hides the Google button** unless it is set in Expo for the build profile. What has to exist outside the repository (owner's steps; I cannot see or do any of them):
1. A Google OAuth client of type iOS for bundle id `com.scoresnap.app`.
2. Supabase Auth: Google provider enabled, that client id listed as an authorized client id; the app sends the ID token plus the original nonce.
3. The client id set as `EXPO_PUBLIC_GOOGLE_CLIENT_ID` in the Expo build environment for the profile that is built.

**One thing to prove on a device or simulator (AUG-1675 part 3), not assumed:** the return address the code uses is `com.scoresnap.app:/oauthredirect`. `app.json` sets only the scheme `snapscore`. Whether the bundle id is also registered as a URL scheme in the built app, and whether Google accepts that return address for an iOS client (some setups require the reversed client id form), is not shown by anything in the repository. If the simulator proof fails, the fix is small (add the reversed-client-id scheme and use it as the return address), but it changes app code and needs a new review. If the owner has not done steps 1 to 3 before the batched build, ship without Google: the button is hidden and nothing else changes.

## 4. Screenshots (needs the Mac lane and the final build; not doable from here)

App Store screenshots are iPhone 6.9 inch only (AUG-399, AUG-65; iPad removed because `supportsTablet` is false). They must come from the exact final commit, with the build variables stated. Candidate screens, to be confirmed by the owner when he picks: new round with sharing on; the share panel ("For people without the app") with the scorer list; the round board; the settle-up screen; the pay-up ticket. The web guest card is not an App Store screenshot. I have not produced or checked any image.
