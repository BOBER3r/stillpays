#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { detect } from './detect.js';
import { apply, planUpgrade } from './fix.js';
import { currentSdk, installSdk, testLive, type Sdk } from './live.js';
import { locate } from './locate.js';
import { broken, render, type Report } from './report.js';

const HELP = `Does your Stellar app still work after this year's upgrades?

  stillworks <folder or GitHub address>

Installs your exact SDK version in a temp folder, sends a real payment with it on testnet,
and shows the lines in your code that use whatever failed. It never runs your code.

  --fix    apply the smallest upgrade that works; only files without uncommitted changes
  --json   machine-readable result
  --help   this text

Exit code: 0 works, 1 something is broken, 2 could not test.`;

/** The oldest supported release line. It needs the fewest code changes, and every run tests that it still works. */
const SMALLEST = '^16.4.1';

const compareMajor = (a: string, b: string) => parseInt(a) - parseInt(b);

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

  say('Installing the SDK version this app uses...');
  const sdks = await Promise.all(targets.map((t) => installSdk(t.name, t.version, t.baseVersion)));
  const smallest = await installSdk('@stellar/stellar-sdk', SMALLEST);
  const unique = [...new Map([...sdks, smallest].map((sdk) => [sdk.dir, sdk])).values()];
  say('Sending test payments on testnet, about 40 seconds...\n');
  const results = await testLive(unique);

  const resultOf = (sdk: Sdk) => results[unique.findIndex((other) => other.dir === sdk.dir)]!;
  const current = currentSdk();
  const passed = resultOf(smallest).checks.every((check) => check.verdict === 'works' || check.field);
  const dirs = targets.map((target) => target.dir);

  const reports: Report[] = targets.map((target, i) => {
    const sdk = sdks[i]!;
    const result = resultOf(sdk);
    const apis = new Set(result.checks.filter((c) => c.verdict === 'broken').flatMap((c) => c.api));
    const findings = apis.size ? locate(root, target.dir, sdk, apis, dirs) : [];
    // A removed field only matters to an app that reads it.
    const checks = result.checks.filter((c) => !c.field || findings.some((finding) => c.api.includes(finding.api)));
    const live = { ...result, checks };
    const report = { target, folder: relative(root, target.dir), live, findings };
    if (!checks.some((c) => c.verdict === 'broken' && (!c.field || c.id === 'field-pagingToken'))) return report;
    const removed = findings.filter((finding) => finding.api === 'EventResponse.inSuccessfulContractCall')
      .map(({ file, line }) => ({ file, line, message: 'The network no longer sends inSuccessfulContractCall.' }));
    const plan = (next: Sdk) => {
      const upgrade = planUpgrade(root, target, sdk, next, dirs);
      return { ...upgrade, left: [...removed, ...upgrade.left] };
    };
    const older = passed && compareMajor(sdk.version, smallest.version) <= 0;
    return older ? { ...report, upgrade: plan(smallest), newest: plan(current) } : { ...report, upgrade: plan(current) };
  });
  if (values.fix) apply(root, reports.flatMap((report) => report.upgrade?.edits ?? []));
  console.log(values.json ? JSON.stringify(reports, null, 2) : reports.map((r) => render(r, process.stdout.isTTY, values.fix)).join('\n\n'));
  if (reports.some((report) => broken(report).length)) return 1;
  return reports.some((report) => report.live.checks.some((check) => check.verdict === 'untested')) ? 2 : 0;
}

function open(where: string, say: (text: string) => void): string {
  if (existsSync(where)) return resolve(where);
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(where)) throw new Error(`"${where}" is not a folder or a GitHub address`);
  const dir = mkdtempSync(join(tmpdir(), 'stillworks-app-'));
  say(`Copying ${where}...`);
  execFileSync('git', ['clone', '--quiet', '--depth', '1', where, dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  return dir;
}

main().then((code) => { process.exitCode = code; }, (error: Error) => {
  console.error(`Could not test: ${error.message}`);
  process.exitCode = 2;
});
