import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function run(args = [], input = '', key = 'offline-key') {
  return spawnSync(process.execPath, ['--import', './fixtures/offline-api.js', 'src/cli.js', ...args], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, DEMOMED_API_KEY: key },
    encoding: 'utf8',
    input,
    timeout: 5000,
  });
}

const alerts = {
  high_risk_patients: ['A'],
  fever_patients: ['A'],
  data_quality_issues: ['B'],
};

test('preview stdout is standalone JSON and never submits', () => {
  const { status, stdout, stderr } = run([], 'submit\n');
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), alerts);
  assert.match(stderr, /2 patients/);
  assert.doesNotMatch(stderr, /Mock POST/);
});

test('only explicit confirmation submits, once, with exactly the previewed lists', () => {
  const { status, stdout, stderr } = run(['--submit'], 'submit\n');
  assert.equal(status, 0, stderr);
  assert.ok(stderr.includes(JSON.stringify(alerts, null, 2)));
  assert.equal(stderr.match(/Mock POST/g)?.length, 1);
  assert.deepEqual(JSON.parse(stdout).results.submitted, alerts);
});

test('a blank line, closed stdin or a different answer cancels submission', () => {
  for (const input of ['\n', '', 'yes\n']) {
    const { status, stdout, stderr } = run(['--submit'], input);
    assert.equal(status, 1, stderr);
    assert.equal(stdout, '');
    assert.match(stderr, /Cancelled/);
    assert.doesNotMatch(stderr, /Mock POST/);
  }
});

test('missing credentials and unexpected arguments fail with actionable instructions', () => {
  const noKey = run([], '', '');
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /DEMOMED_API_KEY/);
  const typo = run(['--submt']);
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /Usage/);
});
