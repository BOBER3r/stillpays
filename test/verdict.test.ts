import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveCheck } from '../src/live.js';
import { isNetworkError, NetworkProblem } from '../src/network.js';
import type { Check } from '../src/probe.js';
import { worst } from '../src/judge.js';
import { compare, recall } from '../src/results.js';

const check = (over: Partial<Check>): Check => ({ id: 'x', api: ['RpcServer.getTransaction'], what: 'read', ok: true, ...over });
const verdicts = (own: Check, current: Check[]) => compare([own], current).map((c) => c.verdict);

test('broken means: fails on the app\'s version and passes on the current one', () => {
  assert.deepEqual(verdicts(check({ ok: false, error: 'Bad union switch: 4' }), [check({})]), ['broken']);
});

test('a failure on both versions is not blamed on the app', () => {
  assert.deepEqual(verdicts(check({ ok: false }), [check({ ok: false })]), ['untested']);
  assert.deepEqual(verdicts(check({ ok: false }), []), ['untested']);
});

test('a network failure is not blamed on the app', () => {
  assert.deepEqual(verdicts(check({ ok: false, network: true }), [check({})]), ['untested']);
  assert.ok(isNetworkError(new TypeError('fetch failed')));
  assert.ok(isNetworkError(new Error('Request failed with status code 429')));
  assert.ok(isNetworkError(new NetworkProblem('transaction 1a2b was not included within 40 seconds')));
  assert.ok(!isNetworkError(new Error('Bad union switch: 4')));
});

test('a testnet server that is a few seconds behind is not blamed on the app', () => {
  assert.ok(isNetworkError(new Error('status NOT_FOUND')));
  assert.ok(isNetworkError(new Error('Account not found: GABC')));
  assert.ok(isNetworkError({ code: -32600, message: 'startLedger must be within the ledger range: 5 - 9' }));
});

test('a field the network stopped sending is broken on every version', () => {
  const field = check({ ok: false, field: true });
  assert.deepEqual(verdicts(field, [field]), ['broken']);
  assert.deepEqual(verdicts({ ...field, network: true }, [field]), ['untested']);
});

test('a function this version does not have yet is left out', () => {
  assert.deepEqual(verdicts(check({ absent: true }), [check({})]), []);
});

test('a line is explained by the most serious failure of its function', () => {
  const failed = (id: string, verdict: LiveCheck['verdict']): LiveCheck => ({ id, api: ['RpcServer.getTransaction'], what: id, verdict });
  assert.equal(worst([failed('own-result', 'broken'), failed('read-muxed', 'broken')], 'RpcServer.getTransaction')?.id, 'own-result');
  assert.equal(worst([failed('own-result', 'works'), failed('read-muxed', 'broken')], 'RpcServer.getTransaction')?.id, 'read-muxed');
});

test('a recorded result is only used for the combination that was measured', () => {
  const recorded = { date: '2026-12-25', versions: [
    { version: '13.3.0', base: '13.1.0', testnet: { payment: 'works', 'own-result': 'broken' } as const, errors: { 'own-result': 'Bad union switch: 4' } },
    { version: '16.4.1', testnet: { payment: 'works' } as const, errors: {} },
  ] };
  const sdk = { name: 'stellar-sdk', version: '13.3.0', dir: '/x' };
  const { checks } = recall(recorded, { ...sdk, base: '13.1.0' }, sdk);
  assert.deepEqual(checks.map(({ id, verdict, error }) => [id, verdict, error]), [['payment', 'works', undefined], ['own-result', 'broken', 'Bad union switch: 4']]);
  assert.throws(() => recall(recorded, { ...sdk, base: '14.1.0' }, sdk), /stellar-base 14\.1\.0\. There is no recorded result/);
  assert.throws(() => recall(recorded, { ...sdk, version: '13.2.9' }, sdk), /no recorded result for SDK 13\.2\.9/);
  // SDK 16 no longer uses stellar-base, so one that another package brings along changes nothing.
  assert.equal(recall(recorded, { ...sdk, version: '16.4.1', base: '12.1.1' }, sdk).checks.length, 1);
});
