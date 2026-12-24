import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { LiveCheck, LiveResult, Sdk } from '../src/live.js';
import { main } from '../src/main.js';
import { commit, project } from './project.js';

const NAME = '@stellar/stellar-sdk';
const dir = dirname(fileURLToPath(import.meta.url));
const PAY = `import { rpc } from '${NAME}';\nexport const read = (h: string) => new rpc.Server('x').getTransaction(h);`;

const install = async (name: string, version: string): Promise<Sdk> => ({ name, version: version.replace('^', ''), dir });
/** Stands in for testnet: SDK 13 cannot read its own payment. */
const live = async (installs: Promise<Sdk>[]): Promise<(LiveResult | Error)[]> => Promise.all(installs.map((sdk) => sdk.then((found): LiveResult => {
  const check = (id: string, api: string, broken = false): LiveCheck => ({ id, api: [api], what: id, verdict: broken ? 'broken' : 'works' });
  return {
    sdk: found, current: { name: NAME, version: '17.5.0', dir }, paid: 'abc', canary: { contractId: 'C', owner: 'G', shapes: [], eventLedger: 1 },
    checks: [check('payment', 'RpcServer.sendTransaction'), check('own-result', 'RpcServer.getTransaction', found.version.startsWith('13'))],
  };
}, (error: Error) => error)));

function run(t: TestContext, files: Record<string, string | object>, ...flags: string[]) {
  const root = realpathSync(project({ 'package.json': { dependencies: { [NAME]: '13.3.0' } }, ...files }));
  commit(root);
  const log = t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  return main([root, ...flags], install, live).then((code) => ({
    code, text: String(log.mock.calls.at(-1)?.arguments[0]), manifest: readFileSync(join(root, 'package.json'), 'utf8'),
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
