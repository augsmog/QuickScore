# Web scorer: staging deploy and cutover runbook for snapscore.autumn8.me (AUG-1720 W15, AUG-1755)

Written, not run. **Every step marked OWNER needs his yes in owner-chat first. Nothing here is run by a Claude lane without it.** A Claude lane never deploys to `snapscore.autumn8.me`, never applies SQL to production, never runs an Expo/EAS build.

## What exists today (read-only checks, 30 Nov 2026)

- Hosting: Cloudflare Pages project `snapscore-site` (direct upload), production branch `main`, domains `snapscore-site.pages.dev` and `snapscore.autumn8.me`. It is in the personal Cloudflare account, not the "AugieOS Graph Staging" account.
- Live production deployment: `150898ff-7f18-47d9-a5b7-d90d66ba25e6` (30 Oct 2026, branch `main`). **This is the rollback target.** Re-read it with the list command below on the day; do not trust this line.
- `scripts/deploy-public-pages.sh deploy` publishes `site/` (home, terms, privacy, support only). **It does not publish the web scorer.** The scorer is composed by `scripts/build-web-site.cjs` into `dist-site/` (the static site unchanged, plus `app.html` and a `_redirects` file that rewrites only `/join/*`, `/p/*`, `/r/*` to the app; no catch-all, so a static page can never be replaced by the app).

## Preconditions (all must be true; each is checked, not assumed)

1. **DONE 2026-11-30 (AUG-1601 `a3e9c7c7`, owner-chat applied both files after PASS on `d428b06`).** Delta review PASS on the exact commit being built (AUG-1601), and the owner's yes to apply the two server files, in this order: `20261128000000_web_player_links.sql` (sha256 `f371ddd70c2c8f07831e3459c4c23ce91c8b0d20561e3ab36df97f7ea1ffbdc3`; it also adds `contest_memberships.grant_source` with a trigger and changes `purge_account`, so it is not add-only; **the "Additive only" comment at the top of that file is stale and is corrected in the file's next change**), then `20261128010000_web_score_rules.sql` (`5b14e3a93a49eff69b87e232f9ad7337df9f711950abe80814a4c120fe702835`). Rollbacks: `rollbacks/20261128000000_web_player_links.sql` sha256 `5703074ce41b6b927831a7144ea1f589b995ccb4bb60a72ea3d2cfc19bed238c`, `rollbacks/20261128010000_web_score_rules.sql` `28683a4a62be3192512e23e2742047c4ce8ca47af8e2f4b0f41943ecf82b1517`. The staging site must point at the backend that has them.
2. A read-back after applying: `purge_account` md5 `f74708e509c419e0f7aab93e40f97bc9`, `submit_score` md5 `d3b8758c06e5ed0a624ffaf8adf215b1`, six new tables present and the `grant_source` column (see `e2e/web-links/rehearse-rollback.sh` for the exact queries).
3. Build variables in the shell, never in a file: `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` (the build refuses to run without them), plus the flags used by `e2e/web-links/run.sh` (`EXPO_PUBLIC_FEATURE_ACCOUNT_HANDOFF=false`, `EXPO_PUBLIC_PRO_ENABLED=false`, `EXPO_PUBLIC_FEATURE_LEAGUES=false`, `EXPO_PUBLIC_FEATURE_NATIVE_LINKS=false`).

## Stage 1: staging deploy (AUG-1755). OWNER yes to deploy.

A preview deployment of the same project on branch `web-staging`. It does not touch production.

1. Build: `cd scoresnap && node scripts/build-web-site.cjs` (about 3 minutes; writes `dist-site/`). Check `dist-site/_redirects` has exactly three lines (`/join/*`, `/p/*`, `/r/*` to `/app`) and that `dist-site/privacy`, `support`, `terms` and `index.html` are the same files as in `site/` (`diff -r` over those four).
2. Deploy to the preview branch only: `npx wrangler pages deploy dist-site --project-name snapscore-site --branch web-staging`. The branch must not be `main`. The result is a preview address of the form `https://web-staging.snapscore-site.pages.dev`; record it.
3. Nine-path check on that address, in Chrome and Safari, against the real hosted backend, plus the simulator phone half (AUG-1791, blocked on owner Q7): a player with no app opens a player link, picks a player and scores the group; a spectator link shows the same board and money; a 6-letter code is watch-only; Join box on the home page; a flagged change is held and accepted/denied; Reopen within 1 hour and locked after; poor-signal "not saved" then retried; ended link refused; a static page (`/privacy/`) still the static page. Screenshots from the exact commit, build variables stated.
4. Live updates on the real backend (AUG-1771) and the mark in the client-name header reaching the function (AUG-1601 review notes): both are unproven until this step.

## Stage 2: cutover. OWNER yes, on a page of screenshots (milestone M-C).

1. Re-read the live production deployment id: `GET /accounts/{account}/pages/projects/snapscore-site` (field `canonical_deployment.id`) or Pages dashboard > snapscore-site > Deployments. Write it in the cutover comment on the ticket **before** deploying. If it is not `150898ff…`, the target for rollback is whatever it now is.
2. Deploy the same `dist-site` that passed staging (rebuild only if the commit or variables changed, then repeat Stage 1 step 3): `npx wrangler pages deploy dist-site --project-name snapscore-site --branch main`.
3. Smoke on the real address: `/`, `/privacy/`, `/terms/`, `/support/` unchanged (byte compare against `site/`); `/join/<token>` and `/r/<token>` open the app shell; an unknown path is still a 404, not the app; response headers from `site/_headers` present.
4. Nine-path check on the real address; then one real round scored from a browser and seen in the app.

## Rollback (any time after Stage 2; no rebuild)

1. Fastest: Pages dashboard > snapscore-site > Deployments > the id recorded in Stage 2 step 1 > Rollback. Or `POST /accounts/{account}/pages/projects/snapscore-site/deployments/{id}/rollback`.
2. Check: `curl -sI https://snapscore.autumn8.me/join/x` no longer serves the app shell (404 or the static 404), `/privacy/` unchanged.
3. This restores the static pages only. It does not undo database files and does not touch the app, Supabase or App Store Connect. If the app's "share" features are live in a build already in users' hands, links they sent will 404 until the next deploy: say so on the ticket.
4. Database rollback is separate and ordered: `rollbacks/20261128010000_web_score_rules.sql`, then `rollbacks/20261128000000_web_player_links.sql` (it refuses with the exact text `Roll back 20261128010000_web_score_rules.sql first` otherwise). **The links rollback DELETES every membership a link or watch code created that nobody has since approved or appointed**, drops `grant_source`, and puts `purge_account` back to production's (`16712b9d8713a846eb83585b4e6ad714`). Scores entered by web guests stay (accepted score events are never deleted by a rollback). OWNER yes before running any of them.

## Not covered here

- Where the staging backend lives (production Supabase or a separate project): the owner decides; this runbook assumes the file order above is applied to whatever the build points at.
- DNS: not changed. `snapscore.autumn8.me` already points at the Pages project.
- App Store listing, privacy answers, Google client id, Expo build: see RELEASE READINESS on AUG-1601 (`7f16a90c`).
