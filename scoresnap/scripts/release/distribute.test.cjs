const test = require('node:test');
const assert = require('node:assert/strict');
const { requireBuild, requireCandidate } = require('./distribute.cjs');

const sha = 'abcdef'.repeat(6) + '0123';
const successful = { run_number: 6, head_sha: sha, event: 'workflow_dispatch', status: 'completed',
  conclusion: 'success', html_url: 'https://github.com/augsmog/QuickScore/actions/runs/6' };

test('only the latest eligible check of this revision authorizes distribution', () => {
  assert.equal(requireCandidate([successful], sha), successful.html_url);
  assert.equal(requireCandidate([{ ...successful, event: 'push' }], sha), successful.html_url);
  for (const invalid of [{ head_sha: 'other' }, { event: 'pull_request' }, { conclusion: 'cancelled' },
    { status: 'in_progress' }, { conclusion: 'failure' }]) {
    assert.throws(() => requireCandidate([{ ...successful, ...invalid }], sha));
  }
  assert.throws(() => requireCandidate([], sha));
  assert.throws(() => requireCandidate([successful, { ...successful, run_number: 7, conclusion: 'failure' }], sha));
});

test('submit pins the existing binary to this iOS project, source and equivalent release profile', () => {
  const id = '619fa1ff-07b9-4000-af8a-ffffffffffff', projectId = 'test-project';
  const profile = { environment: 'production', env: { FEATURE: 'a' } };
  const profiles = { production: profile, testflight: structuredClone(profile) };
  const build = { id, gitCommitHash: sha, project: { id: projectId }, platform: 'IOS',
    buildProfile: 'production', status: 'FINISHED', distribution: 'STORE' };
  requireBuild(build, id, sha, profiles, projectId);
  requireBuild({ ...build, buildProfile: 'testflight' }, id, sha, profiles, projectId);
  for (const invalid of [{ id: 'another' }, { gitCommitHash: 'previous' }, { platform: 'ANDROID' },
    { project: { id: 'other' } }, { status: 'ERRORED' }, { distribution: 'INTERNAL' }, { buildProfile: 'preview' }]) {
    assert.throws(() => requireBuild({ ...build, ...invalid }, id, sha, profiles, projectId));
  }
  profiles.testflight.env.FEATURE = 'test-only';
  assert.throws(() => requireBuild({ ...build, buildProfile: 'testflight' }, id, sha, profiles, projectId));
});
