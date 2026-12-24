#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { detect } from './detect.js';
import { apply } from './fix.js';
import { exitCode, judge } from './judge.js';
import { installSdk, testLive } from './live.js';
import { render } from './report.js';

const HELP = `Does your Stellar app still work after the latest network upgrades?

  stillworks <folder or GitHub address>

Installs your exact SDK version in a separate folder, sends a real payment with it on testnet,
and shows the lines in your code that use whatever failed. It never runs your code.

  --fix    apply the smallest upgrade that works; only to files that are committed in Git
  --json   machine-readable result
  --help   this text

Exit code: 0 works, 1 broken or at risk, 2 no certain answer.`;

/** The oldest supported release line. It needs the fewest code changes, and every run tests that it still works. */
const SMALLEST = '^16.4.1';

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true, options: { fix: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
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
  const keys = targets.map(({ name, source, version, baseVersion }) => JSON.stringify([name, version, baseVersion, source]));
  const unique = [...new Set(keys)];
  const [smallest, ...results] = await testLive([
    installSdk('@stellar/stellar-sdk', SMALLEST),
    ...unique.map((key) => installSdk(...JSON.parse(key, (_, value) => value ?? undefined) as Parameters<typeof installSdk>)),
  ], say);
  const dirs = targets.map((target) => target.dir);
  const reports = targets.map((target, i) => judge(root, target, results[unique.indexOf(keys[i]!)]!, smallest!, dirs));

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

main().then((code) => { process.exitCode = code; }, (error: Error) => {
  console.error(`Could not test: ${error.message}`);
  process.exit(2); // without waiting for what is still running
});
