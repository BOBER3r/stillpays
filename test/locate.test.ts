import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { realpathSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Sdk } from '../src/live.js';
import { CHECKS } from '../src/checks.js';
import { locate, openApp } from '../src/locate.js';
import { project } from './project.js';

const here = dirname(fileURLToPath(import.meta.url));
const sdk: Sdk = { name: '@stellar/stellar-sdk', version: '17.5.0', dir: here };
const find = (files: Record<string, string>, apis = ['RpcServer.getTransaction'], using = sdk) => {
  const root = realpathSync(project(files));
  return locate(openApp(root, root, using), new Set(apis)).findings.map(({ file, line, sure }) => ({ file, line, sure }));
};

test('follows the server through another file, a class field and a parameter', () => {
  const found = find({
    'server.ts': `import { rpc } from '@stellar/stellar-sdk';\nexport const server = new rpc.Server('x');`,
    'a.ts': `import { server as s } from './server';\nexport const read = (hash: string) => s.getTransaction(hash);`,
    'b.ts': `import { rpc } from '@stellar/stellar-sdk';\nclass Shop {\n  private node = new rpc.Server('x');\n  read(h: string) { return this.node.getTransaction(h); }\n}`,
    'c.js': `import { Server } from '@stellar/stellar-sdk/rpc';\nconst r = new Server('x');\nr.getTransaction('h');`,
  });
  assert.deepEqual(found.sort((x, y) => x.file.localeCompare(y.file)), [
    { file: 'a.ts', line: 2, sure: true }, { file: 'b.ts', line: 4, sure: true }, { file: 'c.js', line: 3, sure: true },
  ]);
});

test('ignores the same name on another object, in comments and in strings', () => {
  assert.deepEqual(find({
    'a.ts': `import { Keypair } from '@stellar/stellar-sdk';
const solana = { getTransaction: (h: string) => h };
solana.getTransaction(Keypair.random().publicKey());
// server.getTransaction(hash)
const text = 'server.getTransaction(hash)';`,
  }), []);
});

test('marks a match as unsure when the type of the object is unknown', () => {
  assert.deepEqual(find({
    'a.ts': `import { Networks } from '@stellar/stellar-sdk';\nexport const read = (server: any) => server.getTransaction(Networks.TESTNET);`,
  }), [{ file: 'a.ts', line: 2, sure: false }]);
});

test('sees a call in brackets, and one in a helper that never names the SDK', () => {
  assert.deepEqual(find({
    'a.ts': `import { rpc } from '@stellar/stellar-sdk';\nnew rpc.Server('x')['getTransaction']('h');`,
    'wait.js': `export const wait = (server, hash) => server.getTransaction(hash);`,
  }), [{ file: 'a.ts', line: 2, sure: true }, { file: 'wait.js', line: 1, sure: false }]);
});

test('asks for a check by hand when the app hides the server behind an interface of its own', () => {
  assert.deepEqual(find({
    'a.ts': `import { rpc } from '@stellar/stellar-sdk';
interface Chain { getTransaction(hash: string): Promise<{ status: string }> }
export const read = (chain: Chain) => chain.getTransaction('h');
export const chain: Chain = new rpc.Server('x');`,
    'orders.ts': `interface Orders { getTransaction(id: string): Promise<{ total: number }> }
export const total = (orders: Orders) => orders.getTransaction('1');`,
  }), [{ file: 'a.ts', line: 3, sure: false }]);
});

test('finds functions that older SDKs take from stellar-base', () => {
  const old = project({
    'node_modules/@stellar/stellar-sdk/package.json': `{ "name": "@stellar/stellar-sdk", "version": "13.3.0", "types": "./index.d.ts" }`,
    'node_modules/@stellar/stellar-sdk/index.d.ts': `export * from '@stellar/stellar-base';`,
    'node_modules/@stellar/stellar-base/package.json': `{ "name": "@stellar/stellar-base", "version": "13.1.0", "types": "./index.d.ts" }`,
    'node_modules/@stellar/stellar-base/index.d.ts': `export class TransactionBuilder { static fromXDR(xdr: string, network: string): object }\nexport class Memo { static fromXDR(xdr: string): Memo }`,
  });
  const code = { 'a.ts': `import { Memo, TransactionBuilder } from '@stellar/stellar-sdk';\nMemo.fromXDR('x');\nTransactionBuilder.fromXDR('x', 'n');` };
  assert.deepEqual(find(code, ['TransactionBuilder.fromXDR'], { ...sdk, version: '13.3.0', dir: realpathSync(old) }), [{ file: 'a.ts', line: 3, sure: true }]);
  assert.deepEqual(find(code, ['TransactionBuilder.fromXDR']), [{ file: 'a.ts', line: 3, sure: true }]);
});

test('reads the app\'s own code in src/build, but not what a build wrote', () => {
  const code = `import { rpc } from '@stellar/stellar-sdk';\nnew rpc.Server('x').getTransaction('h');`;
  assert.deepEqual(find({ 'src/build/a.ts': code, 'build/b.js': code, 'dist/c.js': code }), [{ file: 'src/build/a.ts', line: 2, sure: true }]);
});

test('reads the code in Vue, Svelte and Astro files, and gives the line in the whole file', () => {
  assert.deepEqual(find({
    'src/lib/stellar.ts': `import { rpc } from '@stellar/stellar-sdk';\nexport const server = new rpc.Server('x');`,
    'src/Pay.vue': `<template>\n  <p title="a > b">server.getTransaction(h)</p>\n</template>
<script lang="ts">import { server } from '@/lib/stellar';</script>
<script setup lang="ts" generic="T extends Array<string>">\nconst read = (h: string) => server.getTransaction(h);\n</script>`,
    'src/Pay.svelte': `<!-- <script>server.getTransaction('old')</script> -->\n<script>\r\n  import { server } from '$lib/stellar';\r\n  $: result = server.getTransaction('h');\r\n</script>`,
    'src/pay.astro': `---\nimport { server } from './lib/stellar';\nif (!Astro.url) return;\nconst result = await server.getTransaction('h');\n---\n<b>{result.status}</b>
<script>\n  import { rpc } from '@stellar/stellar-sdk';\n  const server = { getTransaction: (h: string) => h };\n  server.getTransaction('mine');\n  new rpc.Server('x').getTransaction('h');\n</script>`,
  }).sort((x, y) => x.file.localeCompare(y.file) || x.line - y.line), [
    { file: 'src/pay.astro', line: 4, sure: true }, { file: 'src/pay.astro', line: 11, sure: true },
    { file: 'src/Pay.svelte', line: 4, sure: true }, { file: 'src/Pay.vue', line: 6, sure: true },
  ]);
});

test('follows an object without a type back to what the app puts into it', () => {
  assert.deepEqual(find({
    'wait.js': `export const wait = (server, hash) => server.getTransaction(hash);`,
    'shop.js': `export class Shop {\n  constructor(server) { this.server = server || null; }\n  read(h) { return this.server.getTransaction(h); }\n}`,
    'late.ts': `import { rpc } from '@stellar/stellar-sdk';\nlet server: any;\nexport const open = () => { server = new rpc.Server('x'); };\nexport const read = () => server.getTransaction('h');`,
    'main.js': `import { rpc } from '@stellar/stellar-sdk';\nimport { wait } from './wait';\nimport { Shop } from './shop';\nconst node = new rpc.Server('x');\nwait(node, 'h');\nnew Shop(node).read('h');`,
  }).sort((x, y) => x.file.localeCompare(y.file)), [
    { file: 'late.ts', line: 4, sure: true }, { file: 'shop.js', line: 3, sure: true }, { file: 'wait.js', line: 1, sure: true },
  ]);
});

test('knows the SDK behind a default import, which versions up to 15 give no type', () => {
  const old = project({
    'node_modules/@stellar/stellar-sdk/package.json': `{ "name": "@stellar/stellar-sdk", "version": "13.3.0", "types": "./index.d.ts" }`,
    'node_modules/@stellar/stellar-sdk/index.d.ts': `export * as rpc from './rpc';\ndeclare const _default: any;\nexport default _default;`,
    'node_modules/@stellar/stellar-sdk/rpc.d.ts': `export declare class RpcServer { constructor(url: string); getTransaction(h: string): void; }\nexport { RpcServer as Server };`,
  });
  assert.deepEqual(find({
    'a.ts': `import StellarSdk from '@stellar/stellar-sdk';\nnew StellarSdk.rpc.Server('x').getTransaction('h');`,
  }, ['RpcServer.getTransaction'], { ...sdk, version: '13.3.0', dir: realpathSync(old) }), [{ file: 'a.ts', line: 2, sure: true }]);
});

test('does not guess in a file that uses the other SDK package', () => {
  assert.deepEqual(find({
    'a.ts': `import { rpc } from 'stellar-sdk';\nnew rpc.Server('x').getTransaction('h');`,
    'b.ts': `import { rpc } from '@stellar/stellar-sdk/rpc';\nimport { server } from 'stellar-sdk';\nserver.getTransaction('h');`,
  }), [{ file: 'b.ts', line: 3, sure: false }]);
});

test('without a type, a common name counts only where the line looks like the SDK', () => {
  const lines = (code: string, api: string) => find({ 'a.js': code }, [api]).map(({ line, sure }) => [line, sure]);
  assert.deepEqual(lines(`export const pay = async (tx, res) => {\n  await tx.sign();\n  await tx.send();\n  res.send();\n  tx.send('x');\n};`, 'AssembledTransaction.send'), [[3, false]]);
  assert.deepEqual(lines(`export const list = (server, state) => [\n  server.payments().limit(5),\n  state.payments,\n  state.payments('x'),\n];`, 'HorizonServer.payments'), [[2, false]]);
  assert.deepEqual(lines(`import { contract, db } from './made';\ncontract.Client.from({ contractId: 'C' });\ndb.from('table');`, 'Client.from'), [[2, false]]);
  assert.deepEqual(lines(`export const send = (server, wallet) => {\n  server.sendTransaction('x');\n  wallet.sendTransaction('x');\n};`, 'RpcServer.sendTransaction'), [[2, false]]);
});

test('names the network functions that the app calls and no check covers', () => {
  const root = realpathSync(project({
    'a.ts': `import { Keypair, rpc } from '@stellar/stellar-sdk';\nconst s = new rpc.Server('x');\ns.getFeeStats(); s.getHealth(); s.getLatestLedger(); Keypair.random();`,
  }));
  assert.deepEqual(locate(openApp(root, root, sdk), new Set(), new Set(['RpcServer.getLatestLedger'])).alsoUsed, ['RpcServer.getFeeStats', 'RpcServer.getHealth']);
});

test('does not guess from a name that any library could use', () => {
  assert.deepEqual(find({
    'a.ts': `import { Networks } from '@stellar/stellar-sdk';\nexport const open = (Other: any) => Other.from(Networks.TESTNET);`,
  }, ['Client.from']), []);
});

test('uses the path aliases of the project', () => {
  assert.deepEqual(find({
    'tsconfig.json': `{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } } }`,
    'src/server.ts': `import { rpc } from '@stellar/stellar-sdk';\nexport const server = new rpc.Server('x');`,
    'src/a.ts': `import { server } from '@/server';\nserver.getTransaction('h');`,
  }), [{ file: 'src/a.ts', line: 2, sure: true }]);
});

test('uses path aliases that come from an extended config', () => {
  assert.deepEqual(find({
    'tsconfig.json': `{ "extends": "./config/base.json" }`,
    'config/base.json': `{ "compilerOptions": { "paths": { "@/*": ["../src/*"] } } }`,
    'src/server.ts': `import { rpc } from '@stellar/stellar-sdk';\nexport const server = new rpc.Server('x');`,
    'src/a.ts': `import { server } from '@/server';\nserver.getTransaction('h');`,
  }), [{ file: 'src/a.ts', line: 2, sure: true }]);
});

test('tells RPC and Horizon apart in SDK 12, where both classes are called Server', () => {
  const old = project({
    'node_modules/@stellar/stellar-sdk/package.json': `{ "name": "@stellar/stellar-sdk", "version": "12.3.0", "types": "./lib/index.d.ts" }`,
    'node_modules/@stellar/stellar-sdk/lib/index.d.ts': `export * as SorobanRpc from './rpc/server';\nexport * as Horizon from './horizon/server';`,
    'node_modules/@stellar/stellar-sdk/lib/rpc/server.d.ts': `export declare class Server { constructor(url: string); getTransaction(h: string): Promise<{ status: string }>; }`,
    'node_modules/@stellar/stellar-sdk/lib/horizon/server.d.ts': `export declare class Server { constructor(url: string); getTransaction(h: string): void; }`,
  });
  assert.deepEqual(find({
    'a.ts': `import { SorobanRpc, Horizon } from '@stellar/stellar-sdk';
new SorobanRpc.Server('x').getTransaction('h');
new Horizon.Server('x').getTransaction('h');`,
  }, ['RpcServer.getTransaction'], { ...sdk, version: '12.3.0', dir: realpathSync(old) }), [{ file: 'a.ts', line: 2, sure: true }]);
});

test('leaves out a package inside the folder that has its own SDK version', () => {
  const code = `import { rpc } from '@stellar/stellar-sdk';\nnew rpc.Server('x').getTransaction('h');`;
  const root = realpathSync(project({ 'a.ts': code, 'apps/web/b.ts': code }));
  const found = locate(openApp(root, root, sdk, [root, join(root, 'apps/web')]), new Set(['RpcServer.getTransaction'])).findings;
  assert.deepEqual(found.map((f) => f.file), ['a.ts']);
});

test('finds a removed event field on SDK events only', () => {
  assert.deepEqual(find({
    'a.ts': `import { rpc } from '@stellar/stellar-sdk';
export const good = (r: rpc.Api.GetEventsResponse) => r.events.filter((e) => e.inSuccessfulContractCall);
export const own = { inSuccessfulContractCall: true }.inSuccessfulContractCall;`,
  }, ['EventResponse.inSuccessfulContractCall']), [{ file: 'a.ts', line: 2, sure: true }]);
});

test('finds a removed event field that is taken out by destructuring', () => {
  assert.deepEqual(find({
    'a.ts': `import { rpc } from '@stellar/stellar-sdk';
export const good = (r: rpc.Api.GetEventsResponse) => r.events.filter(({ inSuccessfulContractCall }) => inSuccessfulContractCall);
export const named = (e: rpc.Api.EventResponse) => { const { inSuccessfulContractCall: ok } = e; return ok; };
export const own = ({ inSuccessfulContractCall }: { inSuccessfulContractCall: boolean }) => inSuccessfulContractCall;`,
  }, ['EventResponse.inSuccessfulContractCall']), [{ file: 'a.ts', line: 2, sure: true }, { file: 'a.ts', line: 3, sure: true }]);
});

test('both spellings of a function that SDK 17 renamed count', () => {
  const code = { 'a.ts': `import { TransactionBuilder } from '@stellar/stellar-sdk';\nTransactionBuilder.fromXdr('x', 'n');\nTransactionBuilder.fromXDR('x', 'n');` };
  assert.deepEqual(find(code, CHECKS['open-transaction'].api).map(({ line, sure }) => [line, sure]), [[2, true], [3, true]]);
});
