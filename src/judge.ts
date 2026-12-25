// Decides what the test results mean for one app. An SDK version can fail a check that an app never needs.
import { basename, relative } from 'node:path';
import type { Target } from './detect.js';
import { planUpgrade, type Upgrade } from './fix.js';
import type { LiveCheck, LiveResult } from './live.js';
import { type Finding, locate, openApp } from './locate.js';

/**
 * broken: a line in the app uses something that always fails.
 * risk: a line uses something that fails on some data, such as a new kind of transaction.
 * unclear: it depends on something that the type check cannot see, such as who made a transaction.
 * untested: the test did not finish.
 */
export type State = 'broken' | 'risk' | 'unclear' | 'untested' | 'works';
export interface Report {
  target: Target;
  folder: string;
  state: State;
  /** Why there is no result at all. */
  problem?: string;
  live?: LiveResult;
  findings: Finding[];
  unreadable: string[];
  /** SDK functions that the app calls and that no check tries. */
  alsoUsed: string[];
  upgrade?: Upgrade;
  /** The version to take instead if the app has to handle the new W... addresses. */
  better?: string;
}

/** These checks fail only when the data holds something new. */
const DEPENDS_ON_DATA = new Set(['client', 'events', 'transactions', 'read-muxed', 'read-delegated', 'read-shared']);
/** This one fails only on a new kind of transaction that someone else made. Most apps open only their own. */
export const DEPENDS_ON_ORIGIN = 'open-transaction';
const FIELD_WITHOUT_FIX = 'EventResponse.inSuccessfulContractCall';

/** A version that cannot read even its own ordinary payment cannot read any other transaction, so every list of them fails too. */
export const everyListFails = (checks: LiveCheck[]) => checks.some((check) => check.id === 'own-result' && check.verdict === 'broken');

/** False if the check fails only on some data. */
export const alwaysFails = (checks: LiveCheck[], { id }: LiveCheck) => !DEPENDS_ON_DATA.has(id) || (id === 'transactions' && everyListFails(checks));

/** The new W... addresses. No line in the app tells if one can reach it, so this never changes the answer. */
export const failsOnAddresses = (checks: LiveCheck[]) => checks.some((check) => check.id === 'address' && check.verdict === 'broken');

/** The most serious check that did not pass for a function. Checks are listed from most to least serious. */
export const worst = (checks: LiveCheck[], api: string) =>
  checks.find((check) => check.verdict === 'broken' && check.api.includes(api)) ??
  checks.find((check) => check.verdict === 'untested' && check.api.includes(api));

export function stateOf(checks: LiveCheck[], findings: Finding[], unreadable: string[]): State {
  const hit = (sure: boolean) => findings.filter((finding) => finding.sure === sure).map((finding) => worst(checks, finding.api)!);
  const failed = hit(true).filter((check) => check.verdict === 'broken');
  const [byOrigin, certain] = [failed.filter((check) => check.id === DEPENDS_ON_ORIGIN), failed.filter((check) => check.id !== DEPENDS_ON_ORIGIN)];
  if (certain.some((check) => alwaysFails(checks, check))) return 'broken';
  if (certain.length) return 'risk';
  // Without the payment nothing after it was tried.
  if (hit(true).length > failed.length || checks.some((check) => check.id === 'payment' && check.verdict !== 'works')) return 'untested';
  if (byOrigin.length || hit(false).length || (unreadable.length && checks.some((check) => check.api.length && check.verdict !== 'works'))) return 'unclear';
  return 'works';
}

/** `smallest` is the result for the oldest supported SDK, or an error if it could not be tested. */
export function judge(root: string, target: Target, live: LiveResult | Error, smallest: LiveResult | Error, nested: string[]): Report {
  const base = { target, folder: relative(root, target.dir) || basename(root), findings: [], unreadable: [], alsoUsed: [] };
  if (live instanceof Error) return { ...base, state: 'untested', problem: live.message };

  const failed = new Set(live.checks.filter((check) => check.verdict !== 'works').flatMap((check) => check.api));
  const app = openApp(root, target.dir, live.sdk, nested, failed);
  const { findings, alsoUsed } = locate(app, failed, new Set(live.checks.flatMap((check) => check.api)));
  // A removed field only matters to an app that reads it.
  const checks = live.checks.filter((check) => !check.field || findings.some((finding) => check.api.includes(finding.api)));
  const state = stateOf(checks, findings, app.unreadable);
  const report: Report = { ...base, state, live: { ...live, checks }, findings, unreadable: app.unreadable, alsoUsed };

  const upgradeHelps = findings.some((finding) => finding.api !== FIELD_WITHOUT_FIX) || app.unreadable.length > 0;
  const next = nextSdk(live, smallest);
  if (state === 'works' || state === 'untested' || !upgradeHelps || !next) return report;
  const upgrade = planUpgrade(app, target, next);
  const removed = findings.filter((finding) => finding.api === FIELD_WITHOUT_FIX)
    .map(({ file, line }) => ({ file, line, message: 'The network no longer sends inSuccessfulContractCall.' }));
  return { ...report, upgrade: { ...upgrade, left: [...removed, ...upgrade.left] }, better: next !== live.current && failsOnAddresses((smallest as LiveResult).checks) ? live.current.version : undefined };
}

/** The oldest supported SDK if it passed everything. No answer about it means no plan, never a bigger jump. */
function nextSdk(live: LiveResult, smallest: LiveResult | Error) {
  const major = (version: string) => parseInt(version);
  if (major(live.sdk.version) > major(live.current.version)) return undefined;
  if (smallest instanceof Error) return undefined;
  const checks = smallest.checks.filter((check) => !check.field && check.api.length);
  if (major(live.sdk.version) > major(smallest.sdk.version) || checks.some((check) => check.verdict === 'broken')) return live.current;
  return checks.every((check) => check.verdict === 'works') ? smallest.sdk : undefined;
}

/** 0 works, 1 broken or at risk, 2 no certain answer. */
export function exitCode(reports: Report[]): number {
  if (reports.some(({ state }) => state === 'broken' || state === 'risk')) return 1;
  return reports.every(({ state }) => state === 'works') ? 0 : 2;
}
