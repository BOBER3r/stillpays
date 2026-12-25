// Turns a report into plain text. The answer for this app comes first, the evidence after it.
import { everyListFails, type Report, type State, worst } from './judge.js';
import type { LiveCheck } from './live.js';

const EXPLORER = 'https://stellar.expert/explorer/testnet';

/** What a user of the app notices. */
const EFFECT: Record<string, string> = {
  payment: 'The app cannot send a contract call or a payment through RPC.',
  'own-result': 'The payment goes through, but the app gets an error instead of the result. A user may pay again.',
  'client-send': 'The call goes through, but the app gets an error instead of the result. A user may send it again.',
  client: 'The app cannot open contracts that accept the new W... addresses.',
  account: 'The app cannot load an account through RPC.',
  airdrop: 'The faucet creates the account, but the app gets an error. Only testnet has a faucet.',
  'latest-ledger': 'The app gets an error before it can read recent activity.',
  events: 'The list fails as soon as one event involves a liquidity pool or a claimable balance. In December 2026 that was true for more than 8 in 10 lists of token transfers on mainnet. Asking only for your own contract\'s events is usually fine if it is not a token.',
  'field-pagingToken': 'No error appears. The app gets undefined instead of a position, so it can read the same events again.',
  'field-inSuccessfulContractCall': 'No error appears. Upgrading does not fix this: a filter on this field now drops every event, so remove the condition.',
  transactions: 'The list fails as soon as it contains one transaction that this version cannot read, from anyone.',
  ledgers: 'The app gets an error for every ledger, because this version cannot read the current ledger header.',
  'contract-data': 'The app cannot read contract data.',
  'horizon-account': 'The app cannot read accounts.',
  'horizon-payment': 'The app cannot send classic payments.',
  'horizon-history': 'The app cannot show an account\'s history.',
  'read-muxed': 'The app gets an error when a payment uses a W... address.',
  'read-delegated': 'The app gets an error when a smart account pays with a delegate\'s approval.',
  'read-shared': 'The app gets an error when a contract is created with shared code.',
  'open-transaction': 'Opening a transaction from someone else fails if it uses one of the new kinds. Check this if the app is a wallet, a relay or takes transactions from another service. Transactions that the app built itself are fine.',
};

const EVERY_LIST_FAILS = 'The list fails every time, because this version cannot read the result of any current transaction.';

/** From the SDK's RELEASE_POLICY.md. */
const SUPPORT: Record<string, string> = { 16: 'supported until 2027-03-31, needs Node 22', 17: 'the active version, needs Node 22.12' };
const SHOWN = 8;

export function render(raw: Report, color: boolean, fixed = false): string {
  // File names and code come from the project. Control characters in them could fake or hide output.
  const report: Report = JSON.parse(JSON.stringify(raw), (_, value) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ') : value);
  const { target, folder, state, problem, live, findings, unreadable, upgrade, alsoUsed } = report;
  const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const [red, green, yellow, bold, dim] = [paint(31), paint(32), paint(33), paint(1), paint(2)];
  const at = (file: string, line: number, text: string) => `    ${bold(`${file}:${line}`)}  ${text}`;

  if (!live) return `${yellow('COULD NOT TEST')}  ${bold(folder)}\n\n  ${problem}`;
  const sdk = `SDK ${live.sdk.version}`;
  const failed = live.checks.filter((check) => check.verdict !== 'works');
  const headline: Record<State, string> = {
    broken: `${red('BROKEN')}  ${bold(folder)} uses functions that fail on ${sdk}`,
    risk: `${yellow('AT RISK')}  ${bold(folder)} uses functions that fail on ${sdk} as soon as the data holds something new`,
    unclear: `${yellow('CHECK BY HAND')}  ${bold(folder)} may use functions that fail on ${sdk}`,
    untested: `${yellow('COULD NOT TEST')}  ${bold(folder)}: ${live.checks[0]?.verdict === 'broken'
      ? `${sdk} could not send the test payment, so the rest was not tried` : 'the test did not finish. Run it again.'}`,
    works: `${green('WORKS')}  ${bold(folder)} ${failed.length ? `uses nothing that failed on ${sdk}` : `is on ${sdk}, which passed every check`}`,
  };
  const out = [headline[state]];

  const groups = Map.groupBy(findings, (finding) => worst(live.checks, finding.api)!);
  for (const [check, group] of [...groups].sort(([a], [b]) => live.checks.indexOf(a) - live.checks.indexOf(b))) {
    const effect = check.id === 'transactions' && everyListFails(live.checks) ? EVERY_LIST_FAILS : EFFECT[check.id] ?? check.what;
    out.push('', `  ${check.verdict === 'untested' ? `Not tested: ${check.what}` : effect}`);
    for (const { file, line, code, sure } of group) out.push(at(file, line, dim(code) + (sure ? '' : yellow('  (check by hand: type unknown)'))));
  }
  if (unreadable.length && state !== 'works') out.push('', '  May use the SDK, but Stillworks cannot read this kind of file:', ...unreadable.map((file) => `    ${bold(file)}`));

  if (alsoUsed.length) out.push('', `  Also used, and not covered by any check: ${alsoUsed.join(', ')}`);
  if (target.usedBy) out.push('', '  Not checked, because these get the SDK through this package:', ...limited(target.usedBy.map((dir) => `    ${bold(dir)}`)));

  if (upgrade) {
    out.push('', `  Fix: upgrade to ${bold(upgrade.version)}. It passed every check ${dim(`(${SUPPORT[parseInt(upgrade.version)]})`)}`);
    out.push(`  ${fixed ? 'Changed' : 'Stillworks can change'} ${count(upgrade.edits.length, 'line')}:`);
    out.push(...limited(upgrade.edits.map(({ file, line, from, to }) => at(file, line, `${red(from)} -> ${green(to)}`))));
    if (upgrade.left.length) out.push(`  Left for you, ${count(upgrade.left.length, 'line')}:`, ...limited(upgrade.left.map(({ file, line, message }) => at(file, line, dim(message)))));
    else out.push('  Left for you: nothing that the type check can see.');
    out.push(fixed ? '  Now run your package manager\'s install and your own tests.' : '  To apply it, run the same command with --fix.');
  } else if (state === 'broken' || state === 'risk') {
    if (findings.some((finding) => !finding.api.startsWith('EventResponse.'))) out.push('', '  The upgrade could not be tested this time, so there is no plan. Run it again.');
  }

  const source = target.lockfile ? `from ${target.lockfile}`
    : `${target.unread ? `could not read the version from ${target.unread}` : 'no lockfile'}, so this is what "${target.range}" installs today`;
  out.push('', dim(`  All checks: ${target.name} ${live.sdk.version} (${source}), compared with ${live.current.version} on testnet`));
  const mark: Record<LiveCheck['verdict'], string> = { works: green('ok      '), broken: red('FAILS   '), untested: yellow('untested') };
  for (const check of live.checks) {
    const link = check.id === 'payment' && live.paid ? ` ${EXPLORER}/tx/${live.paid}` : '';
    out.push(`    ${mark[check.verdict]} ${check.what}${dim(link || (check.error ? ` - ${check.error}` : ''))}`);
  }
  return out.join('\n');
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const limited = (lines: string[]) => lines.length > SHOWN ? [...lines.slice(0, SHOWN), `    and ${lines.length - SHOWN} more, see --json`] : lines;
