// What a test says about one SDK version: compared with the current version just now, or recorded earlier.
import { type CheckId, CHECKS } from './checks.js';
import type { LiveCheck, LiveResult, Sdk, Verdict } from './live.js';
import type { Check } from './probe.js';

export function compare(own: Check[], current: Check[]): LiveCheck[] {
  return own.filter((check) => !check.absent).map(({ id, api, what, ok, error, network, field }) => {
    if (ok) return { id, api, what, verdict: 'works' };
    const reference = current.find((check) => check.id === id);
    const verdict = (reference?.ok || field) && !network ? 'broken' : 'untested';
    return { id, api, what, verdict, ...(error && { error }), ...(field && { field }) };
  });
}

/** What `metrics/measure.mjs` recorded for each release. */
export interface Recorded {
  date: string;
  /** `base` is the stellar-base it was measured with. SDK 16 and newer have none. A check that is missing means that this version does not have the function yet. */
  versions: { version: string; base?: string; testnet: Partial<Record<CheckId, Verdict>>; errors: Partial<Record<CheckId, string>> }[];
}

export function recall({ date, versions }: Recorded, sdk: Sdk, current: Sdk): LiveResult {
  const found = versions.find(({ version }) => version === sdk.version);
  if (!found) throw new Error(`there is no recorded result for SDK ${sdk.version}, so it needs a live test.`);
  if (found.base && sdk.base && parseInt(sdk.base) !== parseInt(found.base)) throw new Error(`this app uses SDK ${sdk.version} together with stellar-base ${sdk.base}. There is no recorded result for this pair, so it needs a live test.`);
  const checks = (Object.entries(found.testnet) as [CheckId, Verdict][]).map(([id, verdict]) =>
    ({ id, ...CHECKS[id], verdict, ...(found.errors[id] && { error: found.errors[id] }) }));
  return { sdk, current, recorded: date, checks };
}
