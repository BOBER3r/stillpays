import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Target } from '../src/detect.js';
import { apply, planUpgrade } from '../src/fix.js';
import type { Sdk } from '../src/live.js';
import { openApp } from '../src/locate.js';
import { commit, project } from './project.js';

const NAME = '@stellar/stellar-sdk';
const next: Sdk = { name: NAME, version: '17.5.0', dir: dirname(fileURLToPath(import.meta.url)) };

/** A stand-in for SDK 12, with only the parts these tests need. */
function oldSdk(name = NAME): Sdk {
  const dir = realpathSync(project({
    [`node_modules/${name}/package.json`]: { name, version: '12.3.0', types: './index.d.ts' },
    [`node_modules/${name}/index.d.ts`]: `export * as SorobanRpc from './rpc';\nexport * as rpc from './rpc';`,
    [`node_modules/${name}/rpc.d.ts`]: `export interface BaseEventResponse { id: string; pagingToken: string }
export interface EventResponse extends BaseEventResponse { ledger: number }
export declare class Server { constructor(url: string); gone(): void; events(): EventResponse[]; }`,
    [`node_modules/${name}/minimal/index.d.ts`]: `export * from '../index';`,
    [`node_modules/${name}/minimal/rpc.d.ts`]: `export * from '../rpc';`,
  }));
  return { name, version: '12.3.0', dir };
}

function upgrade(files: Record<string, string>, name = NAME, committed = true) {
  const root = realpathSync(project({ 'package.json': `{\n  "dependencies": { "${name}": "^12.0.0" }\n}`, ...files }));
  if (committed) commit(root);
  const target: Target = { dir: root, name, source: name, range: '^12.0.0', version: '12.3.0' };
  const plan = planUpgrade(openApp(root, root, oldSdk(name)), target, next);
  return { root, plan, read: (file: string) => readFileSync(join(root, file), 'utf8') };
}

test('raises the version in package.json and keeps the rest of the file', () => {
  const { root, plan, read } = upgrade({});
  apply(root, plan.edits);
  assert.equal(read('package.json'), `{\n  "dependencies": { "${NAME}": "^17.5.0" }\n}`);
});

test('SorobanRpc: changes the import and leaves its uses alone', () => {
  const { root, plan, read } = upgrade({
    'a.ts': `import { SorobanRpc } from '${NAME}';\nnew SorobanRpc.Server('x');`,
    'b.ts': `import { SorobanRpc as R } from "${NAME}";\nnew R.Server('x');`,
    'c.ts': `import * as Sdk from '${NAME}';\nnew Sdk.SorobanRpc.Server('x');`,
    'd.js': `const { SorobanRpc } = require('${NAME}');\nnew SorobanRpc.Server('x');`,
  });
  apply(root, plan.edits);
  assert.equal(read('a.ts'), `import { rpc as SorobanRpc } from '${NAME}';\nnew SorobanRpc.Server('x');`);
  assert.equal(read('b.ts'), `import { rpc as R } from "${NAME}";\nnew R.Server('x');`);
  assert.equal(read('c.ts'), `import * as Sdk from '${NAME}';\nnew Sdk.rpc.Server('x');`);
  assert.equal(read('d.js'), `const { rpc: SorobanRpc } = require('${NAME}');\nnew SorobanRpc.Server('x');`);
  assert.deepEqual(plan.left, []);
});

test('import paths: old package name and removed smaller builds', () => {
  const { root, plan, read } = upgrade({
    'a.ts': `import { rpc } from 'stellar-sdk/minimal';\nimport { Server } from 'stellar-sdk/minimal/rpc';\nexport { rpc, Server };`,
  }, 'stellar-sdk');
  apply(root, plan.edits);
  assert.equal(read('a.ts'), `import { rpc } from '${NAME}';\nimport { Server } from '${NAME}/rpc';\nexport { rpc, Server };`);
  assert.match(read('package.json'), new RegExp(`"${NAME}": "\\^17.5.0"`));
});

test('pagingToken: becomes id on SDK events, and stays on other objects', () => {
  const { root, plan, read } = upgrade({
    'a.ts': `import { rpc } from '${NAME}';\nconst own = { pagingToken: 1 };\nexport const next = [new rpc.Server('x').events()[0]!.pagingToken, own.pagingToken];`,
  });
  apply(root, plan.edits);
  assert.match(read('a.ts'), /events\(\)\[0\]!\.id, own\.pagingToken\]/);
});

test('pagingToken: a destructured field keeps its local name', () => {
  const { root, plan, read } = upgrade({
    'a.ts': `import { rpc } from '${NAME}';\nexport const all = new rpc.Server('x').events().map(({ pagingToken, ledger }) => [pagingToken, ledger]);
export const one = () => { const { pagingToken: at } = new rpc.Server('x').events()[0]!; return at; };`,
  });
  apply(root, plan.edits);
  assert.match(read('a.ts'), /\(\{ id: pagingToken, ledger \}\) => \[pagingToken, ledger\]/);
  assert.match(read('a.ts'), /const \{ id: at \}/);
});

test('leaves a SorobanRpc that is not from the SDK alone', () => {
  const { plan } = upgrade({ 'a.ts': `import { SorobanRpc } from './own';\nSorobanRpc.x;`, 'own.ts': 'export const SorobanRpc = { x: 1 };' });
  assert.deepEqual(plan.edits.map((e) => e.file), ['package.json']);
});

test('changes the code in a Vue file, and lists what is left there', () => {
  const file = (name: string) => `<template>\n  <p>SorobanRpc 💸</p>\n</template>\n<script setup>\nimport { ${name} } from '${NAME}';\nnew SorobanRpc.Server('x').gone();\n</script>\n`;
  const { root, plan, read } = upgrade({ 'src/Pay.vue': file('SorobanRpc') });
  apply(root, plan.edits);
  assert.equal(read('src/Pay.vue'), file('rpc as SorobanRpc'));
  assert.deepEqual(plan.left.map(({ file, line }) => ({ file, line })), [{ file: 'src/Pay.vue', line: 6 }]);
});

test('lists what it cannot change, with the line, and not the errors that were there before', () => {
  const { plan } = upgrade({
    // The third line was wrong before too. The new SDK only gives the class another name in the message.
    'a.ts': `import { rpc } from '${NAME}';\nconst before: number = 'already wrong';\nconst same: number = new rpc.Server('x');\nnew rpc.Server('x').gone();`,
  });
  assert.deepEqual(plan.left.map(({ file, line }) => ({ file, line })), [{ file: 'a.ts', line: 4 }]);
  assert.match(plan.left[0]!.message, /gone/);
});

// TypeScript adds "Did you mean ...?" to the first ten unknown names only, and gives the error another number then.
test('an old error is not a new one because TypeScript has a hint for it this time', () => {
  const { plan } = upgrade({
    'a.ts': Array.from({ length: 10 }, (_, i) => `const store${i} = 0; $store${i};`).join('\n'),
    'b.ts': 'const events = 0; $events.pagingToken;',
  });
  assert.deepEqual(plan.left, []);
});

test('lists a pinned version and a second SDK entry, because it leaves them alone', () => {
  const { plan } = upgrade({
    'package.json': `{\n  "dependencies": { "stellar-sdk": "^12.0.0", "${NAME}": "^14.0.0" },\n  "overrides": { "${NAME}": "12.3.0" }\n}`,
  }, 'stellar-sdk');
  assert.deepEqual(plan.edits, []);
  assert.deepEqual(plan.left.map(({ file, line }) => `${file}:${line}`), ['package.json:3', 'package.json:2']);
});

test('writes nothing when a file has changes that are not committed', () => {
  const { root, plan, read } = upgrade({});
  writeFileSync(join(root, 'package.json'), `${read('package.json')}\n`);
  assert.throws(() => apply(root, plan.edits), /Commit these files first/);
  assert.match(read('package.json'), /\^12\.0\.0/);
});

test('writes nothing outside Git, where the change could not be undone', () => {
  const { root, plan, read } = upgrade({}, NAME, false);
  assert.throws(() => apply(root, plan.edits), /Commit these files first/);
  assert.match(read('package.json'), /\^12\.0\.0/);
});

test('with both package names listed it changes nothing, because the other entry was not tested', () => {
  const { plan } = upgrade({
    'package.json': `{ "dependencies": { "stellar-sdk": "^12.0.0", "${NAME}": "^17.0.0" } }`,
    'a.ts': `import { rpc } from 'stellar-sdk';\nnew rpc.Server('x').events();`,
  }, 'stellar-sdk');
  assert.deepEqual(plan.edits, []);
  assert.match(plan.left[0]!.message, /already listed too/);
});

test('lists a version pinned in pnpm-workspace.yaml', () => {
  const { plan } = upgrade({ 'pnpm-workspace.yaml': `packages: ['.']\noverrides:\n  '${NAME}': 12.3.0\n` });
  assert.deepEqual(plan.left.map(({ file, line }) => `${file}:${line}`), ['pnpm-workspace.yaml:2']);
});

test('a second Git folder hidden in the project cannot run a command', () => {
  const root = realpathSync(project({ 'pkg/package.json': `{ "dependencies": { "${NAME}": "^12.0.0" } }` }));
  const [pkg, marker] = [join(root, 'pkg'), join(root, 'RAN')];
  commit(pkg);
  for (const [key, value] of [['core.worktree', pkg], ['core.fsmonitor', `touch '${marker}' #`]]) execFileSync('git', ['config', key!, value!], { cwd: pkg });
  for (const entry of readdirSync(join(pkg, '.git'))) renameSync(join(pkg, '.git', entry), join(pkg, entry));
  rmdirSync(join(pkg, '.git'));
  commit(root);
  const target: Target = { dir: pkg, name: NAME, source: NAME, range: '^12.0.0', version: '12.3.0' };
  assert.throws(() => apply(root, planUpgrade(openApp(root, pkg, oldSdk()), target, next).edits), /nothing was written/);
  assert.equal(existsSync(marker), false);
});
