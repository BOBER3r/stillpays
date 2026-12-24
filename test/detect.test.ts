import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect } from '../src/detect.js';
import { project } from './project.js';

const SDK = '@stellar/stellar-sdk';
const app = { dependencies: { [SDK]: '^13.0.0' } };

test('npm: the locked version wins over the range', () => {
  const [found] = detect(project({
    'package.json': app,
    'package-lock.json': { packages: { [`node_modules/${SDK}`]: { version: '13.1.0' }, 'node_modules/@stellar/stellar-base': { version: '13.0.1' } } },
  }));
  assert.equal(found?.version, '13.1.0');
  assert.equal(found?.baseVersion, '13.0.1');
  assert.equal(found?.lockfile, 'package-lock.json');
});

test('a library that only lists the SDK as a peer dependency is checked too', () => {
  const [found] = detect(project({ 'package.json': { peerDependencies: { [SDK]: '^13.0.0' } } }));
  assert.equal(found?.range, '^13.0.0');
});

test('npm workspaces: a package\'s own copy wins over the shared one', () => {
  const root = project({
    'package.json': {},
    'apps/web/package.json': app,
    'apps/api/package.json': app,
    'package-lock.json': { packages: {
      [`node_modules/${SDK}`]: { version: '14.0.0' },
      [`apps/web/node_modules/${SDK}`]: { version: '13.3.0' },
    } },
  });
  const versions = Object.fromEntries(detect(root).map((t) => [t.dir.slice(root.length + 1), t.version]));
  assert.deepEqual(versions, { 'apps/web': '13.3.0', 'apps/api': '14.0.0' });
});

test('npm: with two SDK copies, each keeps its own stellar-base', () => {
  const found = detect(project({
    'package.json': { dependencies: { [SDK]: '^14.0.0', 'stellar-sdk': '^13.0.0' } },
    'package-lock.json': { packages: {
      [`node_modules/${SDK}`]: { version: '14.0.0' },
      'node_modules/@stellar/stellar-base': { version: '14.0.0' },
      'node_modules/stellar-sdk': { version: '13.3.0' },
      'node_modules/stellar-sdk/node_modules/@stellar/stellar-base': { version: '13.1.0' },
    } },
  }));
  assert.deepEqual(found.map((t) => [t.version, t.baseVersion]), [['14.0.0', '14.0.0'], ['13.3.0', '13.1.0']]);
});

test('pnpm: reads the package\'s own entry and drops the peer suffix', () => {
  const [found] = detect(project({
    'web/package.json': app,
    'pnpm-lock.yaml': `lockfileVersion: '9.0'
importers:
  .: {}
  web:
    dependencies:
      '${SDK}':
        specifier: ^13.0.0
        version: 13.3.0(react@19.0.0)
packages:
  '@stellar/stellar-base@13.1.0':
    resolution: {integrity: x}
`,
  }));
  assert.equal(found?.version, '13.3.0');
  assert.equal(found?.baseVersion, '13.1.0');
});

test('yarn classic and yarn berry', () => {
  const classic = `# yarn lockfile v1\n\n\n"${SDK}@^12.0.0", "${SDK}@^13.0.0":\n  version "13.2.0"\n  resolved "x"\n`;
  const berry = `__metadata:\n  version: 8\n\n"${SDK}@npm:^13.0.0":\n  version: 13.2.1\n  resolution: "x"\n`;
  assert.equal(detect(project({ 'package.json': app, 'yarn.lock': classic }))[0]?.version, '13.2.0');
  assert.equal(detect(project({ 'package.json': app, 'yarn.lock': berry }))[0]?.version, '13.2.1');
});

test('bun', () => {
  const lock = `{\n  "packages": {\n    "${SDK}": ["${SDK}@13.0.0", "", {}, "sha512-x"],\n  }\n}`;
  assert.equal(detect(project({ 'package.json': app, 'bun.lock': lock }))[0]?.version, '13.0.0');
});

test('bun workspaces: a package\'s own copy wins', () => {
  const lock = `{ "workspaces": { "": { "name": "all" }, "web": { "name": "@x/web", }, },
    "packages": { "${SDK}": ["${SDK}@14.0.0"], "@x/web/${SDK}": ["${SDK}@13.3.0"], } }`;
  assert.equal(detect(project({ 'web/package.json': app, 'bun.lock': lock }))[0]?.version, '13.3.0');
});

test('yarn resolutions: the only locked version counts, whatever package.json asks for', () => {
  const lock = `# yarn lockfile v1\n\n"${SDK}@13.1.0":\n  version "13.1.0"\n`;
  assert.equal(detect(project({ 'package.json': app, 'yarn.lock': lock }))[0]?.version, '13.1.0');
});

test('an npm: alias keeps the name the app imports and finds the locked version', () => {
  const manifest = { dependencies: { 'stellar-old': `npm:${SDK}@^13.0.0` } };
  const locks: Record<string, string> = {
    'package-lock.json': `{ "packages": { "node_modules/stellar-old": { "name": "${SDK}", "version": "13.3.0" } } }`,
    'yarn.lock': `"stellar-old@npm:${SDK}@^13.0.0":\n  version "13.3.0"\n`,
    'pnpm-lock.yaml': `importers:\n  .:\n    dependencies:\n      stellar-old:\n        specifier: npm:${SDK}@^13.0.0\n        version: '${SDK}@13.3.0'\n`,
    'bun.lock': `{ "packages": { "stellar-old": ["${SDK}@13.3.0", ""], } }`,
  };
  for (const [file, text] of Object.entries(locks)) {
    const [found] = detect(project({ 'package.json': manifest, [file]: text }));
    assert.deepEqual([found?.name, found?.source, found?.version], ['stellar-old', SDK, '13.3.0'], file);
  }
});

test('a fork is not passed off as the real SDK, even when the lockfile shows a normal version', () => {
  const lock = { packages: { [`node_modules/${SDK}`]: { version: '13.3.0', resolved: 'git+ssh://git@example.com/fork.git' } } };
  for (const range of ['github:someone/fork', 'someone/fork', 'npm:other-sdk@13.3.0', 'file:../fork']) {
    assert.equal(detect(project({ 'package.json': { dependencies: { [SDK]: range } }, 'package-lock.json': lock }))[0]?.version, range);
  }
});

test('names a lockfile that does not tell the version', () => {
  const [found] = detect(project({ 'package.json': app, 'yarn.lock': '# yarn lockfile v1\n' }));
  assert.deepEqual([found?.version, found?.lockfile, found?.unread], ['^13.0.0', undefined, 'yarn.lock']);
});

test('without a lockfile it keeps the range and says so', () => {
  const [found] = detect(project({ 'package.json': app }));
  assert.equal(found?.version, '^13.0.0');
  assert.equal(found?.lockfile, undefined);
});

test('ignores installed packages and projects without the SDK', () => {
  assert.deepEqual(detect(project({ 'package.json': {}, 'node_modules/x/package.json': app })), []);
});

const twoLocks = {
  'pnpm-lock.yaml': `importers:\n  .:\n    dependencies:\n      '${SDK}':\n        specifier: ^13.0.0\n        version: 13.3.0\n`,
  'package-lock.json': { packages: { [`node_modules/${SDK}`]: { version: '17.5.0' } } },
};

test('two lockfiles that disagree: it does not pick one', () => {
  const [found] = detect(project({ 'package.json': app, ...twoLocks }));
  assert.equal(found?.conflict, 'package-lock.json has 17.5.0, pnpm-lock.yaml has 13.3.0');
});

test('two lockfiles: the packageManager field decides, also from a folder above', () => {
  const named = { ...app, packageManager: 'pnpm@9.0.0' };
  const own = detect(project({ 'package.json': named, ...twoLocks }))[0];
  const above = detect(project({ 'package.json': { packageManager: 'pnpm@9.0.0' }, 'web/package.json': app, 'web/pnpm-lock.yaml': twoLocks['pnpm-lock.yaml'], 'web/package-lock.json': twoLocks['package-lock.json'] }))[0];
  for (const found of [own, above]) assert.deepEqual([found?.version, found?.conflict], ['13.3.0', undefined]);
});

test('two lockfiles that agree are fine', () => {
  const same = { packages: { [`node_modules/${SDK}`]: { version: '13.3.0' } } };
  assert.equal(detect(project({ 'package.json': app, ...twoLocks, 'package-lock.json': same }))[0]?.version, '13.3.0');
});

test('several locked versions and none for this range: it does not pick the first', () => {
  const yarn = ['12.3.0', '13.3.0'].map((v) => `"${SDK}@${v}":\n  version "${v}"\n`).join('\n');
  const pnpm = `packages:\n  '${SDK}@12.3.0': {}\n  '${SDK}@13.3.0': {}\n`;
  for (const [file, text] of [['yarn.lock', yarn], ['pnpm-lock.yaml', pnpm]] as const) {
    const [found] = detect(project({ 'package.json': app, [file]: text }));
    assert.deepEqual([found?.version, found?.unread], ['^13.0.0', file]);
  }
});

test('names the packages that get the SDK through another one', () => {
  const found = detect(project({
    'packages/stellar/package.json': { name: '@x/stellar', ...app },
    'apps/web/package.json': { dependencies: { '@x/stellar': 'workspace:*' } },
    'apps/docs/package.json': { dependencies: { react: '19' } },
  }));
  assert.deepEqual(found.map((target) => target.usedBy), [['apps/web']]);
});
