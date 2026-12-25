import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { LiveCheck, LiveResult, Sdk } from '../src/live.js';
import { main } from '../src/main.js';
import { commit, project } from './project.js';

delete process.env.GITHUB_ACTIONS; // on GitHub itself, only the test that asks for it

const NAME = '@stellar/stellar-sdk';
const dir = dirname(fileURLToPath(import.meta.url));
const PAY = `import { rpc } from '${NAME}';\nexport const read = (h: string) => new rpc.Server('x').getTransaction(h);`;

const install = async (name: string, version: string): Promise<Sdk> => ({ name, version: version.replace('^', ''), dir });
/** Stands in for testnet: SDK 13 cannot read its own payment. */
const live = async (installs: Promise<Sdk>[]): Promise<(LiveResult | Error)[]> => Promise.all(installs.map((sdk) => sdk.then((found): LiveResult => {
  const check = (id: string, api: string, broken = false): LiveCheck => ({ id, api: [api], what: id, verdict: broken ? 'broken' : 'works' });
  return {
    sdk: found, current: { name: NAME, version: '17.5.0', dir }, paid: 'abc',
    checks: [check('payment', 'RpcServer.sendTransaction'), check('own-result', 'RpcServer.getTransaction', found.version.startsWith('13'))],
  };
}, (error: Error) => error)));

function run(t: TestContext, files: Record<string, string | object>, ...flags: string[]) {
  return runOn(t, 30, live, files, ...flags);
}
function runOn(t: TestContext, protocol: number, test: typeof live, files: Record<string, string | object>, ...flags: string[]) {
  const root = realpathSync(project({ 'package.json': { dependencies: { [NAME]: '13.3.0' } }, ...files }));
  commit(root);
  const log = t.mock.method(console, 'log', () => {});
  const errors = t.mock.method(console, 'error', () => {});
  return main([root, ...flags], install, test, async () => protocol).then((code) => ({
    code, notes: errors.mock.calls.map((call) => call.arguments[0]).join('\n'), text: String(log.mock.calls.at(-1)?.arguments[0]), manifest: readFileSync(join(root, 'package.json'), 'utf8'),
  }));
}

test('exit code 1 for a broken app, and no file is changed without --fix', async (t) => {
  const { code, text, manifest } = await run(t, { 'a.ts': PAY });
  assert.equal(code, 1);
  assert.match(text, /^BROKEN/);
  assert.match(manifest, /13\.3\.0/);
});

test('--fix writes the upgrade', async (t) => {
  assert.match((await run(t, { 'a.ts': PAY }, '--fix')).manifest, /\^16\.4\.1/);
});

test('exit code 0 for an app that uses nothing that failed', async (t) => {
  assert.equal((await run(t, { 'a.ts': `import { Keypair } from '${NAME}';\nKeypair.random();` })).code, 0);
});

test('exit code 2 when two lockfiles disagree, with both names', async (t) => {
  const { code, text } = await run(t, {
    'a.ts': PAY,
    'package-lock.json': { packages: { [`node_modules/${NAME}`]: { version: '17.5.0' } } },
    'yarn.lock': `"${NAME}@13.3.0":\n  version "13.3.0"\n`,
  });
  assert.equal(code, 2);
  assert.match(text, /package-lock\.json has 17\.5\.0, yarn\.lock has 13\.3\.0/);
});

test('--json prints the same answer for scripts', async (t) => {
  const { code, text } = await run(t, { 'a.ts': PAY }, '--json');
  assert.deepEqual([code, JSON.parse(text)[0].state], [1, 'broken']);
});

test('a wrong call is never a pass', async (t) => {
  t.mock.method(console, 'log', () => {});
  assert.equal(await main([]), 2);
  assert.equal(await main(['--help']), 0);
  await assert.rejects(main([join(dir, 'nowhere')]), /not a folder or a GitHub address/);
  await assert.rejects(main([realpathSync(project({ 'package.json': {} }))]), /no package\.json here asks for/);
});

test('exit code 3 when the network is newer than the checks, also if the current SDK fails too', async (t) => {
  const fine = { 'a.ts': `import { Keypair } from '${NAME}';\nKeypair.random();` };
  const works = await runOn(t, 31, live, fine);
  assert.equal(works.code, 3);
  assert.match(works.notes, /Protocol 31.*up to Protocol 30/s);
  const nothing = await runOn(t, 31, async () => { throw new Error('the current SDK could not finish the test either'); }, fine);
  assert.equal(nothing.code, 3);
  assert.match(nothing.notes, /could not finish/);
  assert.equal((await runOn(t, 31, live, { 'a.ts': PAY })).code, 1);
});

test('on GitHub, each finding gets a mark at its line in the repository', async (t) => {
  t.after(() => { delete process.env.GITHUB_ACTIONS; delete process.env.GITHUB_WORKSPACE; });
  process.env.GITHUB_ACTIONS = 'true';
  process.env.GITHUB_WORKSPACE = realpathSync(tmpdir());
  const { text } = await run(t, { 'src/a, b.ts': PAY });
  assert.match(text, /^::error file=[^,]+\/src\/a%2C b\.ts,line=2,title=getTransaction fails on SDK 13\.3\.0::The payment goes through.*Fix: upgrade to 16\.4\.1\.$/);
});

test('--quick answers from the recorded results, without the network', async (t) => {
  const offline = async () => { throw new Error('--quick asked the network'); };
  const root = realpathSync(project({ 'package.json': { dependencies: { [NAME]: '13.3.0' } }, 'a.ts': PAY }));
  const log = t.mock.method(console, 'log', () => {});
  assert.equal(await main(['--quick', root], install, offline, offline), 1);
  const text = String(log.mock.calls.at(-1)?.arguments[0]);
  assert.match(text, /^BROKEN/);
  assert.match(text, /read the result of its own payment - Bad union switch: 4/);
  assert.match(text, /recorded earlier/);
});

test('--quick gives no answer for a version that was not measured', async (t) => {
  const root = realpathSync(project({ 'package.json': { dependencies: { [NAME]: '13.9.9' } }, 'a.ts': PAY }));
  const log = t.mock.method(console, 'log', () => {});
  assert.equal(await main(['--quick', root], install), 2);
  assert.match(String(log.mock.calls.at(-1)?.arguments[0]), /SDK 13\.9\.9 was not measured in advance/);
});

test('without testnet, the answer comes from the recorded results and says so', async (t) => {
  const down = async () => { throw new Error('friendbot, the testnet faucet, did not fund a test account'); };
  const { code, text, notes } = await runOn(t, 30, down, { 'a.ts': PAY });
  assert.equal(code, 1);
  assert.match(text, /^BROKEN.*recorded earlier/s);
  assert.match(notes, /did not finish: friendbot/);
  const oneDown: typeof live = async (installs) => (await live(installs)).map((result) => result instanceof Error || result.sdk.version !== '13.3.0' ? result : new Error('friendbot is busy'));
  const partly = await runOn(t, 30, oneDown, { 'a.ts': PAY });
  assert.match(partly.text, /^BROKEN.*recorded earlier/s);
  assert.match(partly.notes, /did not finish: friendbot is busy/);
});
