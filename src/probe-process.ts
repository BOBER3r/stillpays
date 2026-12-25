// Runs the checks in a process of their own, against one installed SDK version.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { type Accounts, type Check, probe } from './probe.js';

/** The first line of input. The second one is the canary run. */
export interface ProcessInput { sdkDir: string; sdkName: string; accounts: Accounts }
/** One line of output: first the payment, later all checks. */
export interface ProcessLine { paid?: string; checks?: Check[] }

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const nextLine = async () => JSON.parse((await lines.next()).value!);
const print = (line: ProcessLine, then?: () => void) => process.stdout.write(`${JSON.stringify(line)}\n`, then);

const { sdkDir, sdkName, accounts }: ProcessInput = await nextLine();
const require = createRequire(`${sdkDir}/`);
// The folder was called "soroban" up to 12.0.0. SDKs before 11 have neither.
const types = ['rpc', 'soroban'].map((folder) => join(dirname(require.resolve(sdkName)).replace(/cjs$/, 'esm'), folder, 'api.d.ts')).find(existsSync);
const eventTypes = types ? readFileSync(types, 'utf8') : '';
const checks = await probe({
  S: require(sdkName), accounts, wasm: readFileSync(new URL('../../wasm/stillworks_canary.wasm', import.meta.url)),
  typesMention: (field) => new RegExp(`\\b${field}\\??:`).test(eventTypes),
}, nextLine(), (paid) => print({ paid }));
// Some SDK versions keep a connection open, so the process has to end itself.
print({ checks }, () => process.exit());
