// Runs the same checks on the app's SDK version and on the current one, against the same testnet data.
// A check counts as broken only if the app's version fails and the current version passes.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Keypair } from '@stellar/stellar-sdk';
import { runCanary, type CanaryRun } from './canary.js';
import { fund, NetworkProblem } from './network.js';
import type { Check } from './probe.js';
import type { ProcessInput, ProcessLine } from './probe-process.js';
import { compare, recall, type Recorded } from './results.js';

const run = promisify(execFile);
const PROBE = fileURLToPath(new URL('./probe-process.js', import.meta.url));
const WASM = new URL('../../wasm/stillworks_canary.wasm', import.meta.url);
const RECORDED = new URL('../../metrics/results.json', import.meta.url);
/** Not the shared temp folder: on Linux, another user of the computer could put code there. */
const CACHE = join(homedir(), '.cache', 'stillworks');

export interface Sdk { name: string; version: string; dir: string;
  /** The stellar-base version from the lockfile. SDK 15 and older read the network's data with it. */
  base?: string }
export type Verdict = 'works' | 'broken' | 'untested';
export interface LiveCheck { id: string; api: string[]; what: string; verdict: Verdict; error?: string;
  /** A field the network stopped sending. No SDK version brings it back, so the app's code has to change. */
  field?: boolean }
export interface LiveResult { sdk: Sdk; current: Sdk; paid?: string; canary?: CanaryRun; checks: LiveCheck[];
  /** The day of the test, if the results were recorded earlier. */
  recorded?: string }

/** Also becomes a folder name, so it must not be a path. */
const PACKAGE_NAME = /^(@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/i;
/** A version, a range or a tag such as `latest`. Never an address, a folder or another package's name. */
const FROM_REGISTRY = /^(?!\.)(?!.*\.(tgz|tar))[\w\s.<>=^~|*+-]*$/i;

/**
 * Installs one SDK version from the npm registry into its own folder, with install scripts off.
 * The test then loads it, so a project must not be able to name any other code here.
 * `source` is the package behind an `npm:` alias.
 */
export async function installSdk(name: string, version: string, baseVersion?: string, source = name): Promise<Sdk> {
  if (!PACKAGE_NAME.test(name)) throw new Error(`"${name}" is not a package name`);
  for (const asked of [version, baseVersion ?? '']) {
    if (!FROM_REGISTRY.test(asked)) throw new Error(`this project uses "${asked}" for the SDK, which is not a version from the npm registry`);
  }
  const folder = (exact: string) => join(CACHE, `${name} ${source} ${exact} ${baseVersion ?? ''}`.trim().replace(/[^\w.-]+/g, '_'));
  const installed = (dir: string): Sdk => ({ name, version: JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version, dir, ...(baseVersion && { base: baseVersion }) });
  if (/^\d+\.\d+\.\d+[\w.+-]*$/.test(version) && existsSync(folder(version))) return installed(folder(version));

  // Installed next to its final place and renamed when complete, so an interrupted install is never used.
  mkdirSync(CACHE, { recursive: true });
  const fresh = mkdtempSync(join(CACHE, 'new-'));
  writeFileSync(join(fresh, 'package.json'), JSON.stringify({
    private: true, dependencies: { [name]: source === name ? version : `npm:${source}@${version}` },
    ...(baseVersion && { overrides: { '@stellar/stellar-base': baseVersion } }),
  }));
  try {
    await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error',
      '--fetch-retries=3', '--fetch-retry-mintimeout=1000', '--fetch-retry-maxtimeout=5000'], // npm's own pauses last over a minute
    { cwd: fresh, timeout: 120_000 });
    const dir = folder(installed(fresh).version);
    if (!existsSync(dir)) renameSync(fresh, dir);
    return installed(dir);
  } catch (error) {
    const { stderr, message } = error as { stderr?: string; message: string };
    throw new NetworkProblem(`npm could not install ${source}@${version}: ${(stderr || message).trim().split('\n')[0]}`);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
  }
}

/** The SDK this tool ships with. It is the reference every other version is compared with. */
export function currentSdk(): Sdk {
  const name = '@stellar/stellar-sdk';
  let root = dirname(fileURLToPath(import.meta.resolve(name)));
  while (!root.endsWith(join('@stellar', 'stellar-sdk'))) root = dirname(root);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return { name, version, dir: dirname(PROBE) };
}

interface Probed { paid?: string; checks: Check[] }

/** Tests one SDK version in its own process. The canary's transactions are handed over when they are ready. */
async function probe(sdk: Sdk, canary: Promise<CanaryRun>, onPaid: (sdk: Sdk) => void): Promise<Probed> {
  const [payer, classicPayer, shop] = [Keypair.random(), Keypair.random(), Keypair.random()];
  await Promise.all([payer, classicPayer, shop].map((key) => fund(key.publicKey())));
  const input: ProcessInput = {
    sdkDir: sdk.dir, sdkName: sdk.name, accounts: { payer: payer.secret(), classicPayer: classicPayer.secret(), shop: shop.publicKey() },
  };
  // The SDK does not get this computer's environment variables. They may hold tokens.
  const child = spawn(process.execPath, [PROBE], { env: { SystemRoot: process.env.SystemRoot }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000 });
  let problem = '';
  child.stderr.on('data', (text) => { problem += text; });
  child.stdin.on('error', () => {}); // it stopped early, which shows below
  child.stdin.write(`${JSON.stringify(input)}\n`);
  canary.then((made) => child.stdin.end(`${JSON.stringify(made)}\n`), () => child.kill());

  const result: ProcessLine = {};
  for await (const line of createInterface({ input: child.stdout })) {
    Object.assign(result, JSON.parse(line));
    if (result.paid && !result.checks) onPaid(sdk);
  }
  const reason = problem.split('\n').find((line) => /^\w*(Error|Problem)\b.*:/.test(line)) ?? 'it stopped without a result';
  return { paid: result.paid, checks: result.checks ?? [{ id: 'payment', api: ['RpcServer.sendTransaction'], what: 'run the test', ok: false, error: reason, network: true }] };
}

/** Tests several SDK versions against one canary run. Everything that can wait at the same time does. */
export async function testLive(installs: Promise<Sdk>[], say: (text: string) => void = () => {}): Promise<(LiveResult | Error)[]> {
  const current = currentSdk();
  const making = runCanary(readFileSync(WASM));
  making.then(() => say('  made one transaction of each new kind'), () => {});
  const test = (sdk: Sdk) => probe(sdk, making, ({ version }) => say(`  SDK ${version} paid 25 test XLM`));
  const [canary, reference, ...results] = await Promise.all([
    making, // without it there is nothing to test, so its failure ends the run
    test(current),
    ...installs.map((install) => install.then(async (sdk) => ({ sdk, ...await test(sdk) })).catch((error: Error) => error)),
  ]);
  const failed = reference.checks.find((check) => check.id === 'payment' && !check.ok);
  if (failed) throw new NetworkProblem(`the current SDK could not finish the test either: ${failed.error}`);
  return results.map((result) => result instanceof Error
    ? result
    : { sdk: result.sdk, current, canary, paid: result.paid, checks: compare(result.checks, reference.checks) });
}

/** Takes the place of `testLive` for an instant answer. */
export async function testRecorded(installs: Promise<Sdk>[]): Promise<(LiveResult | Error)[]> {
  const recorded: Recorded = JSON.parse(readFileSync(RECORDED, 'utf8'));
  const current = currentSdk();
  return Promise.all(installs.map((install) => install.then((sdk) => recall(recorded, sdk, current)).catch((error: Error) => error)));
}
