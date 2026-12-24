// The command: find the SDK versions, test them, judge each app, print the answer.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { detect } from './detect.js';
import { apply } from './fix.js';
import { exitCode, judge } from './judge.js';
import { installSdk, type Sdk, testLive } from './live.js';
import { render } from './report.js';

const HELP = `Does your Stellar app still work after the latest network upgrades?

  stillworks <folder or GitHub address>

Installs your exact SDK version in a separate folder, sends a real payment with it on testnet,
and shows the lines in your code that use whatever failed. It never runs your app.

  --fix    apply the smallest upgrade that works; only to files that are committed in Git
  --json   machine-readable result
  --help   this text

Exit code: 0 works, 1 broken or at risk, 2 no certain answer. With --fix it is still about the app before the change.`;

/** The oldest supported release line. It needs the fewest code changes, and every run tests that it still works. */
const SMALLEST = '^16.4.1';

/** `install` and `test` need the network. The unit tests replace them. */
export async function main(args: string[], install = installSdk, test = testLive): Promise<number> {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: { fix: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help || positionals.length !== 1) {
    console.log(HELP);
    return values.help ? 0 : 2;
  }
  const say = (text: string) => { if (!values.json) console.error(text); };
  if (values.fix && !existsSync(positionals[0]!)) throw new Error('--fix needs a folder on this computer');
  const root = realpathSync(open(positionals[0]!, say));
  const targets = detect(root);
  if (!targets.length) throw new Error('no package.json here asks for @stellar/stellar-sdk');

  say('Testing with real payments on testnet, about 35 seconds...');
  const installs = new Map<string, Promise<Sdk>>();
  const keys = targets.map(({ name, source, version, baseVersion, conflict }) => {
    const key = [name, source, version, baseVersion, conflict].join(' ');
    if (!installs.has(key)) installs.set(key, conflict ? Promise.reject(new Error(`${conflict}. Delete the one you do not use, or name your tool in "packageManager".`)) : install(name, version, baseVersion, source));
    return key;
  });
  const [smallest, ...tested] = await test([install('@stellar/stellar-sdk', SMALLEST), ...installs.values()], say);
  const results = new Map([...installs.keys()].map((key, i) => [key, tested[i]!]));
  const dirs = targets.map((target) => target.dir);
  const reports = targets.map((target, i) => judge(root, target, results.get(keys[i]!)!, smallest!, dirs));

  if (values.fix) apply(root, reports.flatMap((report) => report.upgrade?.edits ?? []));
  say('');
  console.log(values.json ? JSON.stringify(reports, null, 2) : reports.map((report) => render(report, process.stdout.isTTY, values.fix)).join('\n\n\n'));
  return exitCode(reports);
}

function open(where: string, say: (text: string) => void): string {
  if (existsSync(where)) return resolve(where);
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(where)) throw new Error(`"${where}" is not a folder or a GitHub address`);
  const dir = join(mkdtempSync(join(tmpdir(), 'stillworks-app-')), basename(where));
  say(`Copying ${where}...`);
  execFileSync('git', ['clone', '--quiet', '--depth', '1', where, dir], {
    stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000, // fail instead of asking for a password
  });
  return dir;
}
