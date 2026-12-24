// Runs the same checks on the app's SDK version and on the current one, against the same testnet data.
// A check counts as broken only if the app's version fails and the current version passes.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Keypair } from '@stellar/stellar-sdk';
import { runCanary, type CanaryRun } from './canary.js';
import { fund, isNetworkError, NetworkProblem } from './network.js';
import type { Check, ProbeInput, ProbeResult } from './probe.js';

const run = promisify(execFile);
const PROBE = fileURLToPath(new URL('./probe.js', import.meta.url));

export interface Sdk { name: string; version: string; dir: string }
export type Verdict = 'works' | 'broken' | 'untested';
export interface LiveCheck { id: string; api: string[]; what: string; verdict: Verdict; error?: string;
  /** A field the network stopped sending. No SDK version brings it back, so the app's code has to change. */
  field?: boolean }
export interface LiveResult { sdk: Sdk; current: Sdk; payment?: ProbeResult['payment']; canary: CanaryRun; checks: LiveCheck[] }

/** A version, a range or a tag such as `latest`. Never an address, a folder or another package's name. */
const FROM_REGISTRY = /^(?!\.)(?!.*\.(tgz|tar))[\w\s.<>=^~|*+-]*$/i;

/**
 * Installs one SDK version from the npm registry into a temp folder, with install scripts off.
 * The test then loads it, so a project must not be able to name any other code here.
 */
export async function installSdk(name: string, version: string, baseVersion?: string): Promise<Sdk> {
  for (const asked of [version, baseVersion ?? '']) {
    if (!FROM_REGISTRY.test(asked)) throw new Error(`this project uses "${asked}" for the SDK, which is not a version from the npm registry`);
  }
  const dir = join(tmpdir(), 'stillworks', `${name}-${version}-${baseVersion ?? 'default'}`.replace(/[^\w.-]+/g, '_'));
  const manifest = join(dir, 'node_modules', name, 'package.json');
  const exact = /^\d+\.\d+\.\d+/.test(version);
  if (!exact || !existsSync(manifest)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      private: true, dependencies: { [name]: version },
      ...(baseVersion && { overrides: { '@stellar/stellar-base': baseVersion } }),
    }));
    await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error'], { cwd: dir })
      .catch((error) => { throw new NetworkProblem(`npm could not install ${name}@${version}: ${String(error.stderr).trim().split('\n')[0]}`); });
  }
  return { name, version: JSON.parse(readFileSync(manifest, 'utf8')).version, dir };
}

/** The SDK this tool ships with. It is the reference every other version is compared with. */
export function currentSdk(): Sdk {
  const name = '@stellar/stellar-sdk';
  let root = dirname(fileURLToPath(import.meta.resolve(name)));
  while (!root.endsWith(join('@stellar', 'stellar-sdk'))) root = dirname(root);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return { name, version, dir: dirname(PROBE) };
}

async function probe(sdk: Sdk, canary: ProbeInput['canary']): Promise<ProbeResult | Error> {
  const [payer, classicPayer, shop] = [Keypair.random(), Keypair.random(), Keypair.random()];
  await Promise.all([payer, classicPayer, shop].map((key) => fund(key.publicKey())));
  const input: ProbeInput = {
    sdkDir: sdk.dir, sdkName: sdk.name, payer: payer.secret(), classicPayer: classicPayer.secret(), shop: shop.publicKey(), canary,
  };
  try {
    const { stdout } = await run(process.execPath, [PROBE, JSON.stringify(input)], { timeout: 120_000, maxBuffer: 1 << 24 });
    return JSON.parse(stdout) as ProbeResult;
  } catch (error) {
    return new Error(String((error as { stderr?: string }).stderr || (error as Error).message).trim().split('\n').find((line) => /^\w*(Error|Problem)\b.*:/.test(line)) ?? 'the test process stopped');
  }
}

export function compare(own: Check[], current: Check[]): LiveCheck[] {
  return own.filter((check) => !check.absent).map(({ id, api, what, ok, error, network, field }) => {
    if (ok) return { id, api, what, verdict: 'works' };
    const reference = current.find((check) => check.id === id);
    const verdict = (reference?.ok || field) && !network ? 'broken' : 'untested';
    return { id, api, what, verdict, ...(error && { error }), ...(field && { field }) };
  });
}

/** Tests several SDK versions against one canary run. */
export async function testLive(sdks: Sdk[]): Promise<LiveResult[]> {
  const current = currentSdk();
  const canary = await runCanary();
  const [reference, ...results] = await Promise.all([current, ...sdks].map((sdk) => probe(sdk, canary)));
  if (reference instanceof Error) throw new NetworkProblem(`the current SDK could not finish the test either: ${reference.message}`);
  return sdks.map((sdk, i) => {
    const result = results[i]!;
    if (result instanceof Error) {
      const verdict = isNetworkError(result) ? 'untested' : 'broken';
      return { sdk, current, canary, checks: [{ id: 'payment', api: ['RpcServer.sendTransaction'], what: 'send a payment', verdict, error: result.message }] };
    }
    return { sdk, current, canary, payment: result.payment, checks: compare(result.checks, reference!.checks) };
  });
}
