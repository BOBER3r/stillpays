import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Target } from '../src/detect.js';
import { apply, planUpgrade } from '../src/fix.js';
import type { Sdk } from '../src/live.js';
import { project } from './project.js';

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

function upgrade(files: Record<string, string>, name = NAME) {
  const root = realpathSync(project({ 'package.json': `{\n  "dependencies": { "${name}": "^12.0.0" }\n}`, ...files }));
  const target: Target = { dir: root, name, range: '^12.0.0', version: '12.3.0' };
  const plan = planUpgrade(root, target, oldSdk(name), next);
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

test('lists what it cannot change, with the line, and not the errors that were there before', () => {
  const { plan } = upgrade({
    'a.ts': `import { rpc } from '${NAME}';\nconst before: number = 'already wrong';\nnew rpc.Server('x').gone();`,
  });
  assert.deepEqual(plan.left.map(({ file, line }) => ({ file, line })), [{ file: 'a.ts', line: 3 }]);
  assert.match(plan.left[0]!.message, /gone/);
});

test('writes nothing when a file has changes that are not committed', () => {
  const { root, plan, read } = upgrade({});
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'ignore' });
  git('init'); git('add', '.'); git('commit', '-m', 'x');
  writeFileSync(join(root, 'package.json'), `${read('package.json')}\n`);
  assert.throws(() => apply(root, plan.edits), /not committed/);
  assert.match(read('package.json'), /\^12\.0\.0/);
});
