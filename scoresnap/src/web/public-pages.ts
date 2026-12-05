import { PRIVACY_PATH, SUPPORT_BASE_URL, SUPPORT_EMAIL, SUPPORT_PATH, TERMS_PATH } from "../config/support";
import { markdownToHtml } from "./markdown";

const MAILTO = `mailto:${SUPPORT_EMAIL}`;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shell(path: string, title: string, main: string) {
  const supportCurrent = path === SUPPORT_PATH ? ' aria-current="page"' : "";
  const privacyCurrent = path === PRIVACY_PATH ? ' aria-current="page"' : "";
  const termsCurrent = path === TERMS_PATH ? ' aria-current="page"' : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<link rel="canonical" href="${SUPPORT_BASE_URL}${path}">
<meta property="og:type" content="website">
<meta property="og:url" content="${SUPPORT_BASE_URL}${path}">
<meta property="og:site_name" content="SnapScore">
<meta property="og:title" content="${escapeHtml(title)}">
<meta name="twitter:card" content="summary">
<link rel="stylesheet" href="/clubhouse/site.css">
</head>
<body>
<a class="skip" href="#content">Skip to content</a>
<header class="masthead">
<a class="brand" href="/" aria-label="SnapScore home">SnapScore</a>
<nav aria-label="SnapScore pages">
<a href="${SUPPORT_PATH}"${supportCurrent}>Support</a>
<a href="${PRIVACY_PATH}"${privacyCurrent}>Privacy policy</a>
<a href="${TERMS_PATH}"${termsCurrent}>Terms</a>
</nav>
</header>
<main id="content" class="${path === "/" ? "home-layout" : "document"}">
${main}
</main>
<footer aria-label="Contact and support"><a href="${SUPPORT_PATH}">Help &amp; support</a><a href="${SUPPORT_PATH}#data-deletion">Delete your data</a>${contactLink()}</footer>
</body>
</html>
`;
}

function contactLink() {
  return `<a class="contact" href="${MAILTO}">${escapeHtml(SUPPORT_EMAIL)}</a>`;
}

export function renderHomePage() {
  return shell("/", "SnapScore", `<section class="hero">
<h1>Build contests.<span>Settle up.</span></h1>
<p class="lede">Set up your group’s golf games in the SnapScore app. Enter scores as you play or scan the card, then see who owes what.</p>
<img class="hole-plan" src="/clubhouse/par-four.webp" alt="" width="852" height="408">
</section>
<form class="join" action="/join/enter" method="get">
<h2 id="join-heading">Join a round</h2>
<p>Enter the code from the organizer to follow the round live. No app or account needed.</p>
<label for="join-code">Round code</label>
<input id="join-code" name="code_entry" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" required>
<button type="submit">Watch the round</button>
</form>`);
}

export function renderSupportPage() {
  return shell(SUPPORT_PATH, "Support · SnapScore", `<h1>Support</h1>
<p class="lede">SnapScore reads a printed scorecard, lets you correct the scores, and adds up the games in the round.</p>
<p>Email ${contactLink()} and we will write back.</p>
<nav class="support-links" aria-label="Support topics"><a href="#common-questions">Common questions</a><a href="#data-deletion">Delete your data</a></nav>
<h2 id="common-questions">Common questions</h2>
<article>
<h3>Scanning a scorecard</h3>
<p>Open the scanner and photograph the printed card. SnapScore reads the scores on the phone first. If that read is uncertain, the photo may be sent for another read. Either way, you get a review screen before the scores are saved.</p>
</article>
<article>
<h3>Reviewing and fixing scores</h3>
<p>The review screen lists every score it found. Change any number that looks wrong, then tap Confirm &amp; Calculate. Until you confirm, the scan is not added to the round.</p>
</article>
<article>
<h3>Settling games</h3>
<p>Open the contest’s Settlement tab to review game totals. Final amounts require the scores and side-game inputs needed by the game. Your group settles directly.</p>
</article>
<article>
<h3>Joining a shared round with a code</h3>
<p>To watch a shared round, enter the organizer’s code on the <a href="/">home page</a> or open their spectator link. To keep score in your browser, ask for the player link and select your name. A code marked “Same browser only” works only on the device and browser that created it.</p>
</article>
<article>
<h3>If a scan is wrong</h3>
<p>Fix the bad holes on the review screen before you confirm. If the whole card looks off, scan it again. On an open round, you can correct an entered score from the scorecard. An ended round retains its recorded scores.</p>
</article>
<h2 id="data-deletion">Delete your data</h2>
<p>In the SnapScore app, open Settings and tap Delete Account. Confirm that you want to delete everything, then confirm again. On a signed-in account, the app requests server deletion before clearing local data. Stay connected and wait for the confirmation. An offline-only profile clears the data on that device.</p>
<p>If deletion fails, sign in again and retry. To request deletion of server data directly, email ${contactLink()}.</p>
<p class="note">The <a href="${PRIVACY_PATH}">privacy policy</a> describes what the app handles.</p>`);
}

/** Render the verified privacy-policy markdown. The wording is not rewritten here. */
export function renderPrivacyPage(markdown: string) {
  return shell(PRIVACY_PATH, "Privacy policy · SnapScore", markdownToHtml(markdown));
}

/** Render the terms markdown. The wording is not rewritten here. */
export function renderTermsPage(markdown: string) {
  return shell(TERMS_PATH, "Terms of Service — SnapScore Golf", markdownToHtml(markdown));
}
