# Working on Stillworks

A command-line tool that tests one app's exact Stellar SDK version on testnet and shows which lines of the app are affected.

## Commands
- `npm ci`, then `npm test`: build and unit tests. No network.
- `npm run check -- <folder>`: a full run on testnet, about half a minute.
- `npm start --prefix web`: the web page with the live payment demo. Run `npm ci --prefix web` first. Type check: `npx tsc -p web`.
- `npm run build && node metrics/measure.mjs && node metrics/charts.mjs`: measure the numbers in the README again and draw its charts. `node metrics/events.mjs` counts the lists of token transfers that fail. `node metrics/faults.mjs` breaks one line at a time and checks that the tests notice.
- `npm run demo`: the sample app, then a full run on it. It ends with exit code 1, because the sample is broken on purpose.
- `cargo test` in `contracts/canary`: contract tests.
- Rebuild the contract, only needed after changing it (Rust 1.95 with the `wasm32v1-none` target, Stellar CLI 30):
  `cd contracts/canary && CARGO_TARGET_DIR=target/wasm stellar contract build --out-dir ../../wasm`

## Order of a run
| File | Job |
|---|---|
| `src/detect.ts` | Find each `package.json` that asks for the SDK, and the version its lockfile pins |
| `src/live.ts` | Install that version in `~/.cache/stillworks`, run the canary and the probes, compare |
| `src/canary.ts` | Make one new transaction of each 2026 kind |
| `src/probe.ts` | Runs in its own process, once per SDK version. Holds the checks |
| `src/locate.ts` | Type-check the app and find lines that use a failed function |
| `src/judge.ts` | Decide what the results mean for this app, and the exit code |
| `src/fix.ts` | Plan the upgrade in memory, list what is left, write only on `--fix` |
| `src/report.ts` | Text output |
| `src/main.ts`, `src/cli.ts` | Options and the order above. `cli.ts` only starts it |

## Rules
- "Broken" needs proof: the app's version fails and the current version passes, on the same data. Anything else is "untested".
- The verdict is about the app, not the SDK. A failed check counts only if a line in the app uses it.
- A check must not depend on what strangers did on testnet. Read the canary's own ledgers.
- Never run or import code from the project being checked. `installSdk` accepts registry versions and plain package names only.
- `src/probe.ts` has to work on every SDK version from 11 on, so it uses no SDK types.
- Testnet and throwaway keys only. No keys in the repo.
- To add a check: add it in `src/probe.ts` with the SDK functions it covers, then add its effect in `src/report.ts`.
