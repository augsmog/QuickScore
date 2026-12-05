#!/usr/bin/env python3
"""Run the production-candidate checks using only disposable local services."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

APP = Path(__file__).resolve().parents[2]
EXPO = APP / "node_modules/.bin/expo"
BASE_URL = "http://127.0.0.1:54892"
SUITES = [
    ("quick-round", ["node", "e2e/release/quick-round-integrity.cjs"], [
        "quick-nine-cold-start", "quick-nine-atomic-input", "quick-nine-overdue-undo", "quick-nine-final-money",
        "quick-nine-validation-finale"]),
    ("four-hour", ["node", "e2e/clubhouse-four-hour-round.mjs"], [
        "four-hour-tee-off", "four-hour-hole-six-review", "four-hour-early-end-relaunch",
        "four-hour-resume-earlier-correction", "four-hour-final-card"]),
    ("paper-round", ["node", "e2e/release-paper-round.mjs"], [
        "paper-scan-entry", "paper-review-blocks-invalid", "paper-score-conflict",
        "paper-confirm-and-retry", "paper-stale-review"]),
    ("existing-personas", ["node", "e2e/clubhouse-scorecard-personas.mjs"], None),
    ("existing-end-sheet", ["node", "e2e/clubhouse-end-sheet.mjs"], None),
    ("shared-round", ["bash", "e2e/web-links/run.sh"], [
        "shared-offline-conflict", "shared-device-rejoin", "shared-spectator-revocation",
        "shared-authorized-correction", "shared-paper-score-sync"]),
]
DATABASE_SUITES = ("web-player-links", "web-score-rules", "web-review-findings", "web-purge-cut",
                   "end-casual-round", "resume-casual-round")


def now():
    return datetime.now(timezone.utc).isoformat()


def system_env():
    # Do not propagate credentials, ambient EXPO_PUBLIC_*, PGURL, or a caller-supplied psql command.
    allowed = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "SYSTEMROOT", "NODE_EXTRA_CA_CERTS",
               "PLAYWRIGHT_BROWSERS_PATH", "CHROMIUM_PATH", "PGBIN", "DOCKER_HOST", "XDG_RUNTIME_DIR")
    return {**{key: os.environ[key] for key in allowed if key in os.environ},
            "CI": "1", "EXPO_NO_DOTENV": "1", "EXPO_NO_TELEMETRY": "1"}


def clean_env():
    env = system_env()
    flags = json.loads((APP / "eas.json").read_text())["build"]["production"]["env"]
    env.update(flags)
    env.update(NODE_ENV="production", RELEASE_ROUND_SIM="1", SENTRY_DISABLE_AUTO_UPLOAD="true")
    if env.get("CHROMIUM_PATH"):
        env["PW_CHROMIUM"] = env["CHROMIUM_PATH"]
    return env, flags


def run_logged(args, env, logfile, timeout):
    print(f"  {logfile.stem}", flush=True)
    with logfile.open("w") as log:
        process = subprocess.Popen(args, cwd=APP, env=env, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        try:
            rc = process.wait(timeout=timeout)
        except BaseException:
            # Let the web-link harness stop its own Postgres/container on interrupted runs.
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            raise
    if rc:
        tail = logfile.read_text(errors="replace").splitlines()[-15:]
        raise RuntimeError(f"{logfile.stem} exited {rc}\n" + "\n".join(tail))


@contextmanager
def serve_host(export, env, output):
    with (output / "host-server.log").open("w") as log:
        server = subprocess.Popen(["node", "e2e/serve.mjs"], cwd=APP, stdout=log, stderr=log,
                                  env={**env, "WEB_ROOT": str(export), "PORT": "54892"})
        try:
            for _ in range(50):
                if server.poll() is not None:
                    raise RuntimeError("Local host server exited; see host-server.log")
                try:
                    with urlopen(BASE_URL, timeout=1) as response:
                        if response.read() == (export / "index.html").read_bytes():
                            break
                except OSError:
                    pass
                time.sleep(0.2)
            else:
                raise RuntimeError("Local organizer export did not become ready")
            yield
        finally:
            server.terminate()
            server.wait(timeout=10)


def case_receipts(path, required):
    doc = json.loads(path.read_text())
    rows = doc["cases"]
    ids = [row["id"] for row in rows]
    missing = set(required) - set(ids)
    if not rows or len(ids) != len(set(ids)) or missing or any(row["status"] != "pass" for row in rows):
        raise ValueError(f"Incomplete, duplicate or failed cases in {path.name}; missing {sorted(missing)}")
    return ids


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="new, empty results directory")
    output = parser.parse_args().out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        parser.error("Use an empty --out directory so prior results cannot satisfy this run")
    env, flags = clean_env()
    sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=APP, text=True).strip()
    dirty = bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=APP, text=True).strip())
    result = {"revision": sha, "workingTreeDirty": dirty, "started": now(), "status": "failed",
              "profile": "production", "publicFlags": flags, "projectChecks": [], "suites": [], "exports": {},
              "organizerAuth": "Persisted synthetic session. Optional remote Supabase credentials omitted."}
    try:
        if os.getenv("GITHUB_ACTIONS") == "true" and (dirty or sha != os.environ["GITHUB_SHA"]):
            raise RuntimeError("CI must verify a clean checkout of the triggering commit")
        with tempfile.TemporaryDirectory(prefix="snapscore-release-") as scratch:
            work = Path(scratch)
            # These are the normal project checks, with their own fixtures and no release feature overrides.
            test_env = {**system_env(), "JEST_CACHE_DIR": str(work / "jest-cache")}
            for name, command in [
                ("typecheck", [str(APP / "node_modules/.bin/tsc"), "--noEmit"]),
                ("jest", [str(APP / "node_modules/.bin/jest"), "--runInBand"]),
                ("distribution-guard", ["node", "--test", "scripts/release/distribute.test.cjs"]),
            ]:
                check = {"name": name, "status": "failed", "started": now()}
                result["projectChecks"].append(check)
                try:
                    run_logged(command, test_env, output / f"{name}.log", 900)
                    check["status"] = "pass"
                except (OSError, RuntimeError, subprocess.TimeoutExpired) as error:
                    check["error"] = str(error)
                    print(error, file=sys.stderr, flush=True)
                finally:
                    check["finished"] = now()
            if any(check["status"] != "pass" for check in result["projectChecks"]):
                raise RuntimeError("Project checks failed; see typecheck.log, jest.log and distribution-guard.log")
            host, guest, ios = [work / name for name in ("organizer", "guest", "ios")]
            backend = {"EXPO_PUBLIC_SUPABASE_URL": "http://127.0.0.1:54399",
                       "EXPO_PUBLIC_SUPABASE_ANON_KEY": "local-stand-in",
                       "EXPO_PUBLIC_WEB_URL": "http://127.0.0.1:54400"}
            for label, platform, target, extra in [
                ("ios", "ios", ios, backend),
                ("organizer", "web", host, {}),
                ("guest", "web", guest, {**backend, "EXPO_PUBLIC_WEB_GUEST_ONLY": "true"}),
            ]:
                run_logged([str(EXPO), "export", "--platform", platform, "--output-dir", str(target), "--max-workers", "2", "--clear"],
                           {**env, **extra}, output / f"export-{label}.log", 600)
                # Fingerprints identify the exact JS assets the checks consumed or compiled.
                files = sorted((target / "_expo/static/js" / platform).glob("*"))
                bundles = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in files if f.is_file()}
                if not bundles:
                    raise RuntimeError(f"No {platform} bundles in {target}")
                result["exports"][label] = {"bundles": bundles, "testOverrides": extra}
            site = work / "site"
            run_logged(["node", "-e", "require('./scripts/build-web-site.cjs').compose(process.argv[1], 'site', process.argv[2])",
                        str(guest), str(site)], env, output / "compose-site.log", 60)
            with serve_host(host, env, output):
                for name, command, required in SUITES:
                    evidence = output / name
                    evidence.mkdir()
                    row = {"suite": name, "status": "failed", "started": now()}
                    result["suites"].append(row)
                    try:
                        run_logged(command, {**env, "BASE_URL": BASE_URL, "OUT_DIR": str(evidence), "DIST": str(site)},
                                   evidence / f"{name}.log", 600)
                        if required is not None:
                            row["cases"] = case_receipts(evidence / "cases.json", required)
                        if name == "shared-round":
                            lines = (evidence / "web-links.log").read_text().splitlines()
                            for suite in DATABASE_SUITES:
                                if f"PASS  server test (supabase/tests/{suite}.sql)" not in lines:
                                    raise ValueError(f"Missing PostgreSQL suite receipt: {suite}")
                            row["postgresSuites"] = list(DATABASE_SUITES)
                        row["status"] = "pass"
                    except (OSError, RuntimeError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
                        row["error"] = str(error)
                        print(error, file=sys.stderr, flush=True)
                    finally:
                        row["finished"] = now()
            if any(row["status"] != "pass" for row in result["suites"]):
                raise RuntimeError("One or more release simulations failed")
            final_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=APP, text=True).strip()
            final_dirty = bool(subprocess.check_output(["git", "status", "--porcelain"], cwd=APP).strip())
            result["finalRevision"] = final_sha
            result["finalWorkingTreeDirty"] = final_dirty
            if final_sha != sha or (not dirty and final_dirty):
                raise RuntimeError("Checkout changed while the release simulation was running")
            result["status"] = "pass"
    except Exception as error:
        result["error"] = str(error)
        print(error, file=sys.stderr)
    finally:
        result["finished"] = now()
        (output / "summary.json").write_text(json.dumps(result, indent=2) + "\n")
        print(f"{result['status'].upper()} — {output}/summary.json", flush=True)
    return 0 if result["status"] == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())
