import assert from 'node:assert/strict';
import test from 'node:test';
import { installSdk } from '../src/live.js';

const SDK = '@stellar/stellar-sdk';
const elsewhere = [
  'file:../evil', '../evil', '/tmp/evil', '.', '~/evil', 'evil.tgz', 'https://evil.example/sdk.tgz', 'evil/sdk', 'github:evil/sdk',
  'git+ssh://git@evil.example/sdk.git', 'npm:evil@1.0.0', '13.3.0 || file:../evil', 'link:../evil', 'workspace:*',
];

test('refuses an SDK that does not come from the npm registry, because the tool loads it', async () => {
  for (const version of elsewhere) await assert.rejects(installSdk(SDK, version), /not a version from the npm registry/, version);
});

test('refuses the same for stellar-base, which the SDK loads', async () => {
  for (const version of elsewhere) await assert.rejects(installSdk(SDK, '13.3.0', version), /not a version from the npm registry/, version);
});
