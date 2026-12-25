import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exitCode, judge } from '../src/judge.js';
import type { LiveCheck, LiveResult } from '../src/live.js';
import { forAgent, render } from '../src/report.js';
import { project } from './project.js';

const NAME = '@stellar/stellar-sdk';
const dir = dirname(fileURLToPath(import.meta.url));
const checks = (failing: Record<string, LiveCheck['verdict']>): LiveCheck[] => ([
  ['payment', 'RpcServer.sendTransaction'], ['own-result', 'RpcServer.getTransaction'], ['latest-ledger', 'RpcServer.getLatestLedger'],
  ['field-inSuccessfulContractCall', 'EventResponse.inSuccessfulContractCall'], ['read-muxed', 'RpcServer.getTransaction'],
  ['open-transaction', 'TransactionBuilder.fromXDR'], ['ledgers', 'RpcServer.getLedgers'], ['transactions', 'RpcServer.getTransactions'], ['address', ''],
] as const).map(([id, api]) => ({
  id, api: api ? [api] : [], what: id, verdict: failing[id] ?? 'works', ...(failing[id] && { error: 'Bad union switch: 4' }), ...(id.startsWith('field') && { field: true }),
}));
const result = (version: string, failing: Record<string, LiveCheck['verdict']> = {}): LiveResult => ({
  sdk: { name: NAME, version, dir }, current: { name: NAME, version: '17.5.0', dir }, paid: 'abc123',
  checks: checks(failing),
});

const PAY = `import { rpc } from '${NAME}';\nexport const read = (h: string) => new rpc.Server('x').getTransaction(h);`;
function report(code: string, live: LiveResult | Error, smallest: LiveResult | Error = result('16.4.1'), file = 'a.ts') {
  const root = realpathSync(project({ 'package.json': `{ "dependencies": { "${NAME}": "13.3.0" } }`, [file]: code }));
  return judge(root, { dir: root, name: NAME, source: NAME, range: '13.3.0', version: '13.3.0' }, live, smallest, [root]);
}
const old = result('13.3.0', { 'own-result': 'broken', 'latest-ledger': 'broken', 'read-muxed': 'broken' });

test('broken: the app calls a function that always fails', () => {
  const found = report(PAY, old);
  assert.equal(found.state, 'broken');
  assert.equal(found.upgrade?.version, '16.4.1');
  assert.equal(exitCode([found]), 1);
  const [headline, , effect, line] = render(found, false).split('\n');
  assert.match(headline!, /^BROKEN/);
  assert.match(effect!, /A user may pay again/);
  assert.match(line!, /a\.ts:2 .*getTransaction/);
});

test('works: the SDK fails checks, but the app does not use those functions', () => {
  const found = report(`import { Keypair } from '${NAME}';\nKeypair.random();`, old);
  assert.deepEqual([found.state, found.upgrade, exitCode([found])], ['works', undefined, 0]);
  assert.match(render(found, false), /^WORKS .*uses nothing that failed on SDK 13\.3\.0/);
});

test('risk: the function fails only on new kinds of transactions', () => {
  const found = report(PAY, result('14.6.1', { 'read-muxed': 'broken' }));
  assert.deepEqual([found.state, exitCode([found])], ['risk', 1]);
});

test('broken: listing ledgers fails on every ledger, not only on some', () => {
  const found = report(PAY.replace('getTransaction(h)', 'getLedgers({ startLedger: 1 })'), result('14.6.1', { ledgers: 'broken', 'read-muxed': 'broken' }));
  assert.deepEqual([found.state, found.upgrade?.version, exitCode([found])], ['broken', '16.4.1', 1]);
  assert.match(render(found, false), /^BROKEN .*\n\n .*every ledger/);
});

test('listing transactions: broken if the SDK cannot read even its own payment, else at risk', () => {
  const list = PAY.replace('getTransaction(h)', 'getTransactions({ startLedger: 1 })');
  const always = report(list, result('13.3.0', { 'own-result': 'broken', transactions: 'broken' }));
  assert.deepEqual([always.state, always.upgrade?.version], ['broken', '16.4.1']);
  assert.match(render(always, false), /^BROKEN .*\n\n .*fails every time/);
  const sometimes = report(list, result('14.6.1', { transactions: 'broken' }));
  assert.equal(sometimes.state, 'risk');
  assert.match(render(sometimes, false), /^AT RISK .*\n\n .*fails as soon as/);
});

test('unclear: only the name matches, or the file cannot be read', () => {
  const byName = report('export const read = (server: any) => server.getTransaction();', old);
  const vue = report(`<script>import { rpc } from '${NAME}'</script>`, old, undefined, 'App.vue');
  assert.deepEqual([byName.state, vue.state, exitCode([byName])], ['unclear', 'unclear', 2]);
  assert.match(render(vue, false), /App\.vue/);
});

test('untested: the network failed on something the app uses', () => {
  const found = report(PAY, result('13.3.0', { 'own-result': 'untested' }));
  assert.deepEqual([found.state, exitCode([found])], ['untested', 2]);
  const text = render(found, false);
  assert.match(text, /^COULD NOT TEST/);
  assert.match(text, /untested own-result/);
});

test('untested: no result at all, and other apps still get theirs', () => {
  const none = report(PAY, new Error('npm could not install it'));
  assert.match(render(none, false), /npm could not install it/);
  assert.equal(exitCode([none]), 2);
  assert.equal(exitCode([none, report(PAY, old)]), 1);
});

test('offers no upgrade when the smallest one could not be tested, instead of a bigger one', () => {
  for (const smallest of [result('16.4.1', { 'latest-ledger': 'untested' }), new Error('offline')]) {
    const found = report(PAY, old, smallest);
    assert.equal(found.upgrade, undefined);
    assert.match(render(found, false), /could not be tested this time/);
  }
});

test('goes to the current version when the smallest one is broken too, or the app is already past it', () => {
  assert.equal(report(PAY, old, result('16.4.1', { 'latest-ledger': 'broken' })).upgrade?.version, '17.5.0');
  assert.equal(report(PAY, result('17.0.1', { 'read-muxed': 'broken' })).upgrade?.version, '17.5.0');
});

test('a removed field that no upgrade brings back gets no upgrade', () => {
  const found = report(`import { rpc } from '${NAME}';\nexport const ok = (e: rpc.Api.EventResponse) => e.inSuccessfulContractCall;`,
    result('16.4.1', { 'field-inSuccessfulContractCall': 'broken' }), result('16.4.1', { 'field-inSuccessfulContractCall': 'broken' }));
  assert.deepEqual([found.state, found.upgrade], ['broken', undefined]);
  assert.match(render(found, false), /remove the condition/);
});

test('control characters from a project never reach the terminal', () => {
  const found = report(`import { rpc } from '${NAME}';\nnew rpc.Server('x').getTransaction('\x1b[2J\x07');`, old);
  assert.doesNotMatch(render(found, false), /[\x00-\x09\x0b-\x1f]/);
});

test('never works when the test payment failed, because nothing after it was tried', () => {
  for (const payment of ['broken', 'untested'] as const) {
    const live = { ...result('11.2.2'), checks: checks({ payment }).slice(0, 1) };
    const found = report(PAY, live);
    assert.deepEqual([found.state, exitCode([found])], ['untested', 2], payment);
  }
  const broken = report(PAY, { ...result('11.2.2'), checks: checks({ payment: 'broken' }).slice(0, 1) });
  assert.match(render(broken, false), /^COULD NOT TEST .*SDK 11\.2\.2 could not send the test payment/);
});

test('unclear: the app opens transactions, and only someone else\'s could fail', () => {
  const open = `import { TransactionBuilder } from '${NAME}';\nexport const read = (xdr: string) => TransactionBuilder.fromXDR(xdr, 'n');`;
  const live = result('14.6.1', { 'open-transaction': 'broken', 'read-muxed': 'broken' });
  const found = report(open, live);
  assert.deepEqual([found.state, found.upgrade?.version, exitCode([found])], ['unclear', '16.4.1', 2]);
  assert.match(render(found, false), /wallet, a relay/);
  assert.equal(report(`${open}\n${PAY.split('\n')[1]!.replace('read', 'result')}\nimport { rpc } from '${NAME}';`, live).state, 'risk');
});

test('says what is left to do, and what it did not look at', () => {
  const found = report(PAY.replace('getTransaction(h)', 'getTransaction(h);\nnew rpc.Server(1).getFeeStats()'), old);
  found.target.usedBy = ['apps/web'];
  found.upgrade!.left = [{ file: 'a.ts', line: 9, message: 'gone is gone' }];
  const text = render(found, false);
  assert.match(text, /Left for you, 1 line:\n\s+a\.ts:9 {2}gone is gone/);
  assert.match(text, /not covered by any check: RpcServer\.getFeeStats/);
  assert.match(text, /get the SDK through this package:\n\s+apps\/web/);
});

test('W... addresses: a note, because only the owner knows if one can reach the app', () => {
  const smallest = result('16.4.1', { address: 'broken' });
  const upgrade = report(PAY, result('13.3.0', { 'own-result': 'broken', address: 'broken' }), smallest);
  assert.equal(upgrade.upgrade?.version, '16.4.1');
  const text = render(upgrade, false);
  assert.match(text, /upgrade to 16\.4\.1\. It can read everything/);
  assert.match(text, /cannot create or show the new W\.\.\. addresses.*17\.5\.0/);
  const works = report(PAY, smallest, smallest);
  assert.deepEqual([works.state, exitCode([works])], ['works', 0]);
  assert.match(render(works, false), /^WORKS .*passed every check but one\n\n .*W\.\.\. addresses/);
  assert.doesNotMatch(render(report(PAY, result('17.5.0')), false), /W\.\.\./);
});

test('the text for an AI agent has the lines, the change and what is left', () => {
  const found = report(PAY, old, result('16.4.1', { address: 'broken' }));
  found.upgrade!.left = [{ file: 'b.ts', line: 9, message: 'gone is gone' }];
  const text = forAgent(found)!;
  assert.match(text, /13\.3\.0.*lines that fail\.\n\n.*A user may pay again\.\n- a\.ts:2: RpcServer\.getTransaction\n/s);
  assert.match(text, /1\. Upgrade the SDK to 16\.4\.1:\n {3}- package\.json:1: replace .*13\.3\.0.* with .*16\.4\.1/);
  assert.match(text, /3\. Fix these lines.*\n {3}- b\.ts:9: gone is gone/);
  assert.match(text, /Ask me first.*16\.4\.1 cannot create or show.*use 17\.5\.0\.\n\nSteps:/s);
});

test('the text for an AI agent: none without a change to make, and no upgrade where it does not help', () => {
  assert.equal(forAgent(report(`import { Keypair } from '${NAME}';\nKeypair.random();`, old)), undefined);
  assert.equal(forAgent(report(PAY, new Error('npm could not install it'))), undefined);
  const field = `import { rpc } from '${NAME}';\nexport const ok = (e: rpc.Api.EventResponse) => e.inSuccessfulContractCall;`;
  const text = forAgent(report(field, result('17.5.0', { 'field-inSuccessfulContractCall': 'broken' })))!;
  assert.match(text, /1\. Change the lines above as described\. An SDK upgrade does not help here\./);
  assert.doesNotMatch(text, /Upgrade the SDK to/);
});
