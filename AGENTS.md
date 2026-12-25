# Working on Stillpays

A command-line tool that tests one app's exact Stellar SDK version on testnet and shows which lines of the app are affected.

## Commands
- `npm ci`, then `npm test`: build and unit tests. No network.
- `npm run check -- <folder>`: a full run on testnet, about half a minute.
- `npm start --prefix web`: the web page. Run `npm run build` and `npm ci --prefix web` first, because the page uses the built tool. Type check: `npx tsc -p web`. After `npm run build --prefix web`, `npx wrangler deploy` in `web/` puts it on stillpays.dev.
- `npm run build && node metrics/measure.mjs && node metrics/charts.mjs`: measure the numbers in the README again and draw its charts. `node metrics/events.mjs` counts the lists of token transfers that fail. `node metrics/faults.mjs` breaks one line at a time and checks that the tests notice.
- `npm run demo`: the sample app, then a full run on it. It ends with exit code 1, because the sample is broken on purpose.
- `cargo test` in `contracts/canary`: contract tests.
- Rebuild the contract, only needed after changing it (Rust 1.95 with the `wasm32v1-none` target, Stellar CLI 30):
  `cd contracts/canary && CARGO_TARGET_DIR=target/wasm stellar contract build --out-dir ../../wasm`

## Order of a run
| File | Job |
|---|---|
| `src/detect.ts` | Find each `package.json` that asks for the SDK, and the version its lockfile pins |
| `src/live.ts` | Install that version in `~/.cache/stillpays`, run the canary and the probes. With `--quick`, look up `metrics/results.json` instead |
| `src/network.ts` | Testnet's addresses and protocol, and what counts as a network problem |
| `src/canary.ts` | Make one new transaction of each 2026 kind |
| `src/checks.ts` | The list of checks: what each one tests, and the SDK functions it covers |
| `src/probe.ts` | Runs the checks on one SDK version. `src/probe-process.ts` starts it in its own process |
| `src/results.ts` | Compare the app's version with the current one, or read a recorded result |
| `src/component.ts` | Take the code out of Vue, Svelte and Astro files |
| `src/locate.ts` | Type-check the app and find lines that use a failed function |
| `src/judge.ts` | Decide what the results mean for this app, and the exit code |
| `src/fix.ts` | Plan the upgrade in memory, list what is left, write only on `--fix` |
| `src/report.ts` | Text output, and the marks in a pull request |
| `src/main.ts`, `src/cli.ts` | Options and the order above. `cli.ts` only starts it |

## Rules
- "Broken" needs proof: the app's version fails and the current version passes, on the same data. Anything else is "untested".
- The verdict is about the app, not the SDK. A failed check counts only if a line in the app uses it.
- A check must not depend on what strangers did on testnet. Read the canary's own ledgers.
- Never run or import code from the project being checked. `installSdk` accepts registry versions and plain package names only.
- `src/probe.ts` has to work on every SDK version from 11 on, so it uses no SDK types.
- Testnet and throwaway keys only. No keys in the repo.
- `src/canary.ts`, `src/probe.ts`, `src/detect.ts` and what they import also run in the web page. `web/src/node.ts` replaces the few Node functions they use.
- To add a check: add it to `src/checks.ts` with the SDK functions it covers, write it in `src/probe.ts`, add its effect in `src/report.ts`, then measure again, because `--quick` and the page use the recorded results.
- After a network upgrade: add checks for what is new, then raise `KNOWN_PROTOCOL` in `src/checks.ts`. Until then every run ends with exit code 3.
