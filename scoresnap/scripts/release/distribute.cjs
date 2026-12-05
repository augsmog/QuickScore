#!/usr/bin/env node
// Check an exact-commit release run before the documented production EAS commands.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const app = path.resolve(__dirname, '../..');
const repo = 'augsmog/QuickScore';
const workflow = 'production-round-simulation.yml';
const modes = new Set(['check', 'build', 'submit', 'update']);

function capture(program, args) {
  return execFileSync(program, args, { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function requireCandidate(runs, sha) {
  const latest = runs.filter(run => run.head_sha === sha && ['push', 'workflow_dispatch'].includes(run.event))
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (!latest || latest.status !== 'completed' || latest.conclusion !== 'success') {
    throw new Error('A successful Production round simulation is required for this commit. ' +
      (latest ? latest.html_url : 'Dispatch the release-only workflow or push a production-candidate-* tag.'));
  }
  return latest.html_url;
}

function requireBuild(build, id, sha, profiles, projectId) {
  if (build.id !== id || build.gitCommitHash !== sha || build.status !== 'FINISHED' ||
      build.platform !== 'IOS' || build.project?.id !== projectId || build.distribution !== 'STORE' ||
      !['production', 'testflight'].includes(build.buildProfile)) {
    throw new Error('Only a finished, store-distributed iOS build of this project at the verified SHA can be submitted.');
  }
  const built = profiles[build.buildProfile];
  const ordered = obj => JSON.stringify(Object.entries(obj || {}).sort(([a], [b]) => a.localeCompare(b)));
  if (built.environment !== profiles.production.environment || ordered(built.env) !== ordered(profiles.production.env)) {
    throw new Error('The candidate build profile differs from the verified production configuration.');
  }
}

function main(argv) {
  const [mode, value, ...extra] = argv;
  if (!modes.has(mode) || extra.length || (['submit', 'update'].includes(mode) !== Boolean(value)) ||
      (mode === 'submit' && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value))) {
    throw new Error('Usage: node scripts/release/distribute.cjs check | build | submit <EAS-build-uuid> | update "<message>"');
  }
  if (capture('git', ['status', '--porcelain', '--untracked-files=all'])) {
    throw new Error('Distribution requires a clean checkout so EAS packages the verified source.');
  }
  const sha = capture('git', ['rev-parse', 'HEAD']);
  const result = JSON.parse(capture('gh', ['api', '--method', 'GET', `repos/${repo}/actions/workflows/${workflow}/runs`,
    '-f', `head_sha=${sha}`, '-f', 'per_page=100']));
  console.log(`Verified ${sha}: ${requireCandidate(result.workflow_runs, sha)}`);
  if (mode === 'check') return;

  const profiles = require('../../eas.json').build;
  const runner = '/workspace/augie-os-control/scripts/eas_run.sh';
  const cmd = fs.existsSync(runner) ? runner : path.join(app, 'node_modules/.bin/eas');
  const prefix = cmd === runner ? ['--worktree', capture('git', ['rev-parse', '--show-toplevel']), '--sha', sha, '--'] : [];
  let args;
  if (mode === 'build') {
    args = ['build', '--platform', 'ios', '--profile', 'production', '--auto-submit', '--non-interactive'];
  } else if (mode === 'submit') {
    const build = JSON.parse(capture(cmd, [...prefix, 'build:view', value, '--json']));
    requireBuild(build, value, sha, profiles, require('../../app.json').expo.extra.eas.projectId);
    args = ['submit', '--platform', 'ios', '--profile', 'production', '--id', value, '--non-interactive'];
  } else {
    args = ['update', '--channel', 'production', '--environment', 'production', '--message', value, '--non-interactive'];
  }
  execFileSync(cmd, [...prefix, ...args], { cwd: app, stdio: 'inherit',
    env: mode === 'update' ? { ...process.env, ...profiles.production.env } : process.env });
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { requireCandidate, requireBuild };
