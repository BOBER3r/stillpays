// Turns results into plain text.
import type { Target } from './detect.js';
import type { Upgrade } from './fix.js';
import type { LiveCheck, LiveResult } from './live.js';
import type { Finding } from './locate.js';

export interface Report { target: Target; folder: string; live: LiveResult; findings: Finding[]; upgrade?: Upgrade; newest?: Upgrade }

const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** What a user of the app notices. */
const EFFECT: Record<string, string> = {
  payment: 'The app cannot send a payment.',
  'own-result': 'The payment goes through, but the app gets an error instead of the result. A user may pay again.',
  'client-send': 'The call goes through, but the app gets an error instead of the result. A user may send it again.',
  client: 'The app cannot open contracts that accept the new W... addresses.',
  'latest-ledger': 'The app gets an error before it can read recent activity.',
  events: 'The list fails as soon as one event involves a liquidity pool or a claimable balance. Lists of token transfers often hit this. Asking only for your own contract\'s events is usually fine.',
  'field-pagingToken': 'No error appears. The app gets undefined instead of a position, so it can read the same events again.',
  'field-inSuccessfulContractCall': 'No error appears. Upgrading does not fix this: a filter on this field now drops every event, so remove the condition.',
  transactions: 'The list fails as soon as it contains one new kind of transaction, from anyone.',
  ledgers: 'The app cannot read ledgers.',
  'contract-data': 'The app cannot read contract data.',
  'horizon-account': 'The app cannot read accounts.',
  'horizon-payment': 'The app cannot send classic payments.',
  'horizon-history': 'The app cannot show an account\'s history.',
  'read-muxed': 'The app fails when a payment uses a W... address.',
  'read-delegated': 'The app fails when a smart account pays with a delegate\'s approval.',
  'read-shared': 'The app fails on contracts that share code.',
};

export const broken = (report: Report) => report.live.checks.filter((check) => check.verdict === 'broken');

/** The most serious failed check for a function. Checks are listed from most to least serious. */
export const worst = (checks: LiveCheck[], api: string) => checks.find((check) => check.verdict === 'broken' && check.api.includes(api));

/** From the SDK's RELEASE_POLICY.md. */
const SUPPORT: Record<string, string> = { 16: 'supported until 2027-03-31, needs Node 22', 17: 'the active version, needs Node 22.12' };
const SHOWN = 8;

export function render({ target, folder, live, findings, upgrade, newest }: Report, color: boolean, fixed = false): string {
  const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const [red, green, yellow, bold, dim] = [paint(31), paint(32), paint(33), paint(1), paint(2)];
  const mark = { works: green('works   '), broken: red('BROKEN  '), untested: yellow('untested') };
  const source = target.lockfile ? `from ${target.lockfile}` : `no lockfile, newest version that "${target.range}" allows`;
  const out = [
    bold(folder || '.'),
    `  ${target.name} ${bold(live.sdk.version)} (${source}), compared with ${live.current.version} on testnet`,
    '',
  ];
  if (live.payment) {
    out.push(`  ${mark.works} send 25 test XLM ${dim(`${EXPLORER}/tx/${live.payment.hash}`)}`);
  }
  for (const check of live.checks) {
    out.push(`  ${mark[check.verdict]} ${check.what}${check.error ? dim(` - ${check.error}`) : ''}`);
  }
  const failed = live.checks.filter((check) => check.verdict === 'broken');
  if (!failed.length) return out.join('\n');

  out.push('', bold(findings.length ? '  Where your code uses what failed' : '  No line in this folder calls a function that failed.'));
  const groups = Map.groupBy(findings, (finding) => worst(failed, finding.api)!);
  for (const [check, group] of groups) {
    out.push('', `  ${EFFECT[check.id] ?? check.what}`);
    for (const { file, line, code, sure } of group) {
      out.push(`    ${bold(`${file}:${line}`)}  ${dim(code)}${sure ? '' : yellow('  (check by hand: type unknown)')}`);
    }
  }
  if (!upgrade) return out.join('\n');

  out.push('', bold(`  Smallest upgrade that passed every check: ${upgrade.version}`) + dim(` (${SUPPORT[upgrade.version.split('.')[0]!]})`));
  out.push(`  ${fixed ? 'Changed' : 'Stillworks can change'} ${count(upgrade.edits.length, 'line')}:`);
  for (const { file, line, from, to } of upgrade.edits.slice(0, SHOWN)) out.push(`    ${bold(`${file}:${line}`)}  ${red(from)} -> ${green(to)}`);
  out.push(...more(upgrade.edits.length));
  if (upgrade.left.length) {
    out.push(`  Left for you, ${count(upgrade.left.length, 'line')}:`);
    for (const { file, line, message } of upgrade.left.slice(0, SHOWN)) out.push(`    ${bold(`${file}:${line}`)}  ${dim(message)}`);
    out.push(...more(upgrade.left.length));
  } else out.push('  Left for you: nothing that the type check can see.');
  if (newest) out.push(dim(`  Going to ${newest.version} instead would leave ${count(newest.left.length, 'line')} for you.`));
  out.push(fixed ? '  Now run your package manager\'s install and your own tests.' : '  To apply it, run the same command with --fix.');
  return out.join('\n');
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const more = (n: number) => (n > SHOWN ? [`    and ${n - SHOWN} more, see --json`] : []);
