# Web links journey (player link, spectator link)

Runs the whole guest journey on one machine, touching nothing hosted:

```sh
cd scoresnap
e2e/web-links/run.sh
```

Options: `DIST=dist-site` reuses a site already built against `http://127.0.0.1:54399`;
`OUT_DIR=<folder>` chooses where screenshots go; `PW_CHROMIUM=<path>` names a Chromium binary
when the project's Playwright has none downloaded; `PGBIN=<folder>` names the PostgreSQL tools.

No PostgreSQL installed? With Docker running, the script starts `postgres:17` in a throwaway
container by itself (bound to this machine only, removed at the end). `WEB_LINKS_DOCKER=1` forces
that path. **The Docker path was written without a Docker daemon to try it on; its first run is
on the Mac.**

Already have an empty PostgreSQL running (for example your own container)? `PGURL=<its address>`
uses it and starts nothing. If this machine has no `psql`, also give
`PSQL="docker exec -i <container> psql -U postgres"`. The script refuses a database that already
has SnapScore tables. **The `PSQL=` form has not been run here either.**

Screen sizes and browsers: `WIDTH=320 HEIGHT=568` (or any size) sets the screen; `BROWSER=webkit`
or `BROWSER=firefox` uses that Playwright browser when it is installed (Safari's engine is
`webkit`). Every run fails if a guest page is wider than the screen or has a button under 44
across. Run here at 320x568, 360x800 and 390x844 in Chromium only.

What it does:

1. Starts a throwaway PostgreSQL with this checkout's schema, the owner and web-link
   proposals, and the ordinary-round end and resume proposals. Runs all six server suites.
2. Seeds one round: two groups, four players, skins at $5, and a player link.
3. Builds the public site (`scripts/build-web-site.cjs`) pointed at a local stand-in backend.
4. Drives five separate browsers: two players with no account keep their groups' cards; a
   spectator watches by link; a second scorer on one card has a change flagged, denied,
   accepted and reconciled; a visitor watches by code from the home page's box; the round is
   finalized, reopened inside the hour and refused after it; then the organizer ends the links.
   A separate ordinary-round journey follows existing scorer and spectator sessions through a
   host's early end and resume, including a scorer who went offline before the end.

The production release rehearsal also sets `RELEASE_ROUND_SIM=1` and an absolute `OUT_DIR`.
It plays a four-person, 18-hole round across 240 simulated minutes, compares all 72 cells at
each checkpoint, and checks the actors and versions on a disputed score. A disconnected scorer
returns after a competing host entry. Later the browser restores its saved identity after its
one-hour guest token expires. A spectator loses access while the original player link and a
separate watch-code session still work. The release directory retains `web-links.log` and
`cases.json`. Only the browsers and local auth issuer use the simulated clock.

What is real and what is not:

| Real | Stand-in |
| --- | --- |
| Every database function, run as the caller's role and identity | Guest sign-in (`bridge.cjs` issues a local identity; no auth service) |
| The site build and its `_redirects` rules | No realtime socket: pages pick up other people's scores on reload or the 30-second poll |
| The web pages, in Chromium at 390x844 | "The organizer" is the server read as the host with SQL, not the phone app. Finalizing and moving the clock past the hour are done with SQL |

The browser checks run against the local backend in Chromium. To run individual server
suites against local Supabase, apply the proposals in the order listed in `run.sh`,
then run the chosen file, for example `psql <local url> -f supabase/tests/resume-casual-round.sql`.

`bridge.cjs` refuses any database address that is not `postgres@127.0.0.1`.
