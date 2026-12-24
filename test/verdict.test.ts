import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, type LiveCheck } from '../src/live.js';
import { isNetworkError, NetworkProblem } from '../src/network.js';
import type { Check } from '../src/probe.js';
import { worst } from '../src/report.js';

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
