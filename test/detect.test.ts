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

test('without a lockfile it keeps the range and says so', () => {
  const [found] = detect(project({ 'package.json': app }));
  assert.equal(found?.version, '^13.0.0');
  assert.equal(found?.lockfile, undefined);
});

test('ignores installed packages and projects without the SDK', () => {
  assert.deepEqual(detect(project({ 'package.json': {}, 'node_modules/x/package.json': app })), []);
});
