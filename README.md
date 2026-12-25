# Stillpays

Finds out if a Stellar app still works after the network upgrades. It makes a real testnet payment with the app's exact SDK version, shows the lines of code that fail, and can fix the version. As a command, a web page and a GitHub Action.

**Try it: [stillpays.dev](https://stillpays.dev)**

[![CI](https://github.com/BOBER3r/stillpays/actions/workflows/ci.yml/badge.svg)](https://github.com/BOBER3r/stillpays/actions/workflows/ci.yml)
[![SDK versions tested live: 49](https://img.shields.io/badge/SDK_versions_tested_live-49-0b7a4b.svg)](#what-breaks)
[![Planted faults: 32 of 32 noticed](https://img.shields.io/badge/planted_faults-32_of_32_noticed-0b7a4b.svg)](#how-it-was-tested)
[![Network: testnet only](https://img.shields.io/badge/network-testnet_only-f07b3f.svg)](#limits)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![A customer pays 25 XLM in a shop that uses SDK 13.3.0. The terminal says the payment failed, but the receipt from the network shows that 25 XLM arrived. The customer tries again and has now paid 50 XLM. With SDK 16.4.1 the same shop says "Paid".](media/demo.webp)

These are real payments on Stellar's test network. Only the waiting is sped up. The same page also [checks any public repo](#in-a-browser).

| 10 of 57 | 0 of 50 | 49 | 1 or 30 seconds |
|:---:|:---:|:---:|:---:|
| active public projects on SDK 15 or older have a line that always fails | recent mainnet transactions could be read by SDK 13 or older | SDK releases tested with real payments, every one since 11.0.0 that still loads | for an answer from recorded results, or from a new payment. No wallet, keys or account |

It is for anyone who maintains a JavaScript or TypeScript app on Stellar.

[Why this matters](#why-this-matters) · [Quick start](#quick-start) · [What it tells you](#what-it-tells-you) · [How it decides](#how-it-decides) · [What breaks](#what-breaks) · [How common it is](#how-common-it-is) · [How it was tested](#how-it-was-tested) · [Limits](#limits) · [Layout](#layout)

## Why this matters

The payment works. What fails is reading the answer. Since September 2025 the network describes the result of a payment in a new format, and `@stellar/stellar-sdk` 13 and older can't read it. So the app shows an error for a payment that went through:

```mermaid
sequenceDiagram
    actor C as Customer
    participant A as App with SDK 13.3.0
    participant S as Stellar network
    C->>A: Buy a coffee for 25 XLM
    A->>S: Send the payment
    Note over S: The shop gets 25 XLM
    A->>S: Did it go through?
    S-->>A: Yes, in the new format
    Note over A: Error: Bad union switch: 4
    A-->>C: Payment failed, please try again
    C->>A: Try again
    A->>S: Send the payment
    Note over S: The shop gets another 25 XLM
```

This is what npm delivered in the week to 24 December 2026:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/charts/downloads-dark.svg">
  <img alt="SDK downloads by major version, 18 to 24 December 2026, without one wallet library. SDK 11 has 0.5%, SDK 12 has 5.8% and SDK 13 has 3.7%, and none of them can read the result of its own payment. SDK 14 has 18.7% and cannot read the new kinds of transactions. SDK 15 has 5.8% and mostly cannot read the latest ledger. SDK 16 has 27.6% and SDK 17 has 37.2%, and about half of 16 and three quarters of 17 read everything." src="media/charts/downloads-light.svg" width="860">
</picture>

These are npm's own numbers: 456,219 downloads. I left out 154,894 more that come from one wallet library, `@trezor/blockchain-link`, because it uses only Horizon, the older API, which still works with the versions it installs. **Of the rest, 1 in 10 were of a version that can't read the result of its own payment, and 41.1% of one that reads everything.** Downloads aren't apps, because a build server fetches the same version again and again, so I also [looked at real projects](#how-common-it-is).

<table>
<tr>
<td width="50%"><img alt="SDK 13.3.0: the terminal says that the payment failed, and the receipt shows 25 XLM received" src="media/sdk-13.webp"></td>
<td width="50%"><img alt="SDK 16.4.1: the terminal says Paid, and the receipt shows 25 XLM received" src="media/sdk-16.webp"></td>
</tr>
<tr>
<td align="center">SDK 13.3.0</td>
<td align="center">SDK 16.4.1, with the same shop code</td>
</tr>
</table>

## Quick start

You need Node 22.12 or newer.

```bash
git clone https://github.com/BOBER3r/stillpays && cd stillpays && npm ci
npm run demo
```

The demo buys a coffee with the [sample app](examples/coffee-shop/src/pay.ts), shows it fail, and then finds the reason. After that, try your own app or any public one:

| Command | What it does | Time |
|---|---|---|
| `npm run demo` | Runs the sample app and checks it | about a minute |
| `npm run check -- ../my-app` | Checks an app on your computer | about 30 seconds |
| `npm run check -- https://github.com/someone/their-app` | Checks a public repo | the same, plus the download |
| `npm run check -- ../my-app --quick` | Answers from recorded results, without a payment | about 2 seconds |
| `npm run check -- ../my-app --fix` | Checks it and applies the upgrade | about 30 seconds |
| `npm run check -- ../my-app --json` | Prints the answer for scripts | about 30 seconds |

### On GitHub

An app can break without a change in its code, so check it on a schedule. In a pull request, the action marks each line that fails:

```yaml
on:
  pull_request:
  workflow_dispatch:
  schedule: [{ cron: '0 6 * * 1' }]
jobs:
  stillpays:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: BOBER3r/stillpays@main
```

The job fails on BROKEN and AT RISK. Without a certain answer it only shows a warning. It also fails when testnet runs a newer protocol than this version of Stillpays knows, so the next upgrade can't pass unnoticed.

### In a browser

[stillpays.dev](https://stillpays.dev) is the page in the film. Below the coffee shop, paste the address of a public GitHub repo. The page runs the same code as the command, so it shows the lines that fail in seconds. "Prove it" then runs the whole live test in your browser: it pays with the app's SDK version, and shows what the app would see next to what the network says. "Copy for your AI agent" copies the lines, the reason and the exact change as a short task for a coding agent.

To run the page yourself:

```bash
npm run build && npm ci --prefix web && npm start --prefix web    # then open http://localhost:4173
```

## What it tells you

This is the answer for the sample app, shortened:

```
BROKEN  coffee-shop uses functions that fail on SDK 13.3.0

  The payment goes through, but the app gets an error instead of the result. A user may pay again.
    src/pay.ts:22  let result = await server.getTransaction(hash);
    src/pay.ts:25  result = await server.getTransaction(hash);

  Fix: upgrade to 16.4.1. It can read everything on the network today (supported until 2027-03-31, needs Node 22)
  It cannot create or show the new W... addresses. Take 17.5.0 instead if people can enter such an address in your app, or if it shows other people's transactions.
  Stillpays can change 1 line:
    package.json:9  "@stellar/stellar-sdk": "13.3.0" -> "@stellar/stellar-sdk": "^16.4.1"
  Left for you: nothing that the type check can see.
```

Below that it lists every check, with a link to the payment it made. With `--fix`, the sample app needs one changed line:

```diff
-    "@stellar/stellar-sdk": "13.3.0",
+    "@stellar/stellar-sdk": "^16.4.1",
```

| Answer | Meaning | Exit code |
|---|---|:---:|
| **WORKS** | Stillpays found nothing in your code that fails | 0 |
| **BROKEN** | A line uses something that fails every time | 1 |
| **AT RISK** | A line fails as soon as the data holds something new, such as a [new kind of transaction](#what-breaks) | 1 |
| **CHECK BY HAND** | It depends on something that Stillpays can't see. It says what | 2 |
| **COULD NOT TEST** | The test didn't finish, or it isn't clear which SDK version you use | 2 |

Exit code 3 means that testnet runs a newer protocol than this version of Stillpays knows.

It also names the SDK functions that your code calls and that no check covers.

## How it decides

```mermaid
flowchart LR
    L["Your lockfile"] -->|exact version| Y["Your SDK<br/>reads them"]
    T["New testnet payments,<br/>one of each new kind"] --> Y
    T --> N["The current SDK<br/>reads them"]
    Y --> D{"Fails only<br/>on yours?"}
    N --> D
    D -->|no| W["WORKS"]
    D -->|yes| F["Functions<br/>that fail"]
    F --> M{"Does your<br/>code call one?"}
    P["Your code,<br/>type-checked"] --> M
    M -->|yes| B["BROKEN or AT RISK,<br/>with lines and a fix"]
    M -->|no| W
    M -->|can't tell| H["CHECK BY HAND"]
```

- **The same test on two versions.** Your SDK version and the current one read the same transactions. A check fails only if yours fails and the current one passes. If testnet is down, the answer comes from [recorded results](metrics/results.json) and says so.
- **Real transactions.** Each run deploys its own copy of a small [canary contract](contracts/canary/src/lib.rs) and makes one transaction of each kind that 2026 added. So the result doesn't depend on what strangers did on testnet that minute.
- **Your code, by type.** Stillpays type-checks your source against the SDK version it tested, so a `getTransaction` from another library is not a match. That includes the code in Vue, Svelte and Astro files. If an object has no type, Stillpays follows it back to what your app puts into it. If that doesn't help either, a line that looks like the SDK is marked "check by hand".
- **A small upgrade.** `--fix` goes to 16.4.1, the oldest supported line, because that needs the fewest changes. It reads everything on the network today, but it can't create or show a `W...` address. If one can reach your app, take 17.5.0. An app that is already on 17 goes there anyway. It also rewrites imports and names that moved, checks the types of the result, and lists what is left for you.
- **Safe to run on code you don't know.** It reads the code and never runs it. The SDK comes only from the npm registry, without its install scripts, and can't see your environment variables. `--fix` changes only files that are committed in Git, so you can always undo it.

## What breaks

What each SDK version could do on testnet on 25 December 2026:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/charts/versions-dark.svg">
  <img alt="What works on which SDK version. 11.0.0 to 11.2.2 cannot send a contract payment at all. 11.3.0 to 13.3.0 fail on their own payment, token events and all three new kinds of transactions. 14.0.0 to 15.0.1 fail on the three new kinds and on lists of everyone's transactions. 15.1.0 also fails on the latest ledger. 16.0.0 to 16.2.0 fail on the latest ledger, shared code, payments to W addresses and lists. 16.3.0, 16.3.1 and 17.0.0 to 17.2.1 fail on the latest ledger, payments to W addresses and lists. 16.4.0 and 16.4.1 read everything, but cannot show a W address. 17.3.0 to 17.5.0 pass everything." src="media/charts/versions-light.svg" width="860">
</picture>

Most of it comes from four upgrades:

| Upgrade | Mainnet date | What is new | Read by SDK |
|---|---|---|---|
| Protocol 23 | 3 September 2025 | The format of payment results | 14.0.0 and newer |
| Protocol 27 | 8 July 2026 | Approval by a delegate ([CAP-71](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0071.md)) | 16.0.0 and newer |
| Protocol 28 | 16 September 2026 | Contracts that share code ([CAP-85](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0085.md)) | 16.3.0 and newer |
| Protocol 30 | 23 November 2026 | Payments to `W...` addresses ([CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md)) | 16.4.0 and 16.4.1, 17.3.0 and newer. Only 17.3.0 and newer can also create and show such an address |

The dates are from [Stellar's version list](https://developers.stellar.org/docs/networks/software-versions). The last column is what I measured.

**On mainnet, too.** I let the same 49 versions read recent mainnet data, without sending anything:

| Call on mainnet | Versions that failed | How often |
|---|---|---|
| `getTransaction` | 13.3.0 and older | 50 of 50 transactions |
| `getTransactions` | 12.3.0 to 13.3.0 | 10 of 10 pages |
| `getLatestLedger` | 15.1.0 to 16.3.1, 17.0.0 to 17.2.1 | every time |
| `getLedgers` | 14.3.0 to 16.3.1, 17.0.0 to 17.2.1 | 10 of 10 ledgers |
| `getEvents`, transfers of the 10 busiest tokens | 13.3.0 and older | 80 of 99 lists |

The first four fail every time on these versions, so Stillpays reports them as BROKEN. `getEvents` is AT RISK, because a list fails only if one of its transfers involves a liquidity pool or a claimable balance. For USDC that was every list, for XLM 9 of 10. The share changes with the tokens that are busy: four runs gave 81% to 94%.

From 14.0.0 on, every version read all 50 transactions and all 99 lists. So the three new kinds of 2026 are still rare on mainnet, and an app on SDK 14 that only sends payments has some time left.

**Two breaks give no error at all.** The network stopped sending `pagingToken` and, since Protocol 30, `inSuccessfulContractCall` on events, though many SDK versions still promise them. The second one is missing on every version, also the current one. Code that keeps only events where it is true now drops every event. Stillpays looks for code that reads these fields.

**What still works.** All versions from 11.3.0 on could load accounts, send payments and list an account's history through Horizon, the older API. An app that uses nothing else gets WORKS.

## How common it is

GitHub's code search gave me 469 public repos that use the SDK. 97 of them were started before September 2026 and changed after 23 November. **57 of those 97 ask for SDK 15 or older**, and I ran Stillpays on these 57:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="media/charts/survey-dark.svg">
  <img alt="57 active public projects on SDK 15 or older: 11 broken, 21 at risk, 12 to check by hand, 1 could not be tested, 12 work." src="media/charts/survey-light.svg" width="860">
</picture>

I read the code behind all 11 broken ones. 10 are real, and one is a false alarm: a fallback that never runs. I didn't run those apps, and I don't name them here. The sample isn't random, because the search returns only its first hits.

## How it was tested

| What | Result |
|---|---:|
| Unit tests, on Node 22 and 24 | **99 of 99** pass |
| Planted faults: one line of Stillpays broken at a time ([list](metrics/faults.mjs)) | **32 of 32** noticed by the tests |
| Hand check of the BROKEN answers in the survey | **10 of 11** right |
| Fix tried on copies of three real projects: new type errors that Stillpays had listed | **9 of 9** |
| SDK versions tested live, with 99.4% of the downloads ([data](metrics/results.json)) | **49** |
| Instant answers against live ones, on the 57 surveyed projects | the same for **248 of 249** packages, and it refuses the other one |
| The web page against the command, on the 57 surveyed projects | the same answer for **249 of 249** packages |

The charts and the numbers about SDK versions come from three scripts. `node metrics/measure.mjs` measures the versions again in about 5 minutes, `node metrics/events.mjs` the lists of token transfers in about 2, and `node metrics/charts.mjs` draws the charts.

These transactions show each new kind on testnet:

| What | Where |
|---|---|
| Canary contract | [`CABKX6KY...LXMQNP`](https://stellar.expert/explorer/testnet/contract/CABKX6KYL3NNVSRSKJQAJC5ON5I5HKXZR3KRJMVRFKGYGL3EIGLXMQNP) |
| Payment to a `W...` address (CAP-84) | [`6326f173...`](https://stellar.expert/explorer/testnet/tx/6326f173a2072fcda5bbbf9e105314dfcefdbdaf39204a0c1c0805249e1314be) |
| Approval by a delegate (CAP-71) | [`65f52ab6...`](https://stellar.expert/explorer/testnet/tx/65f52ab65889b8b5752d9f003ce1805e421b90d23a1102b08e7ff1bf57f89865) |
| Contract that shares code (CAP-85) | [`c794831c...`](https://stellar.expert/explorer/testnet/tx/c794831cdd70920360de35311a2fbf1df1b52ffa6be499671b25730d702ab6c1) |

Testnet is wiped from time to time, so these links can stop working. Every run makes new ones, and prints a link to its payment if your SDK version could send one.

## Limits

- **Nothing is mocked in the tool.** Only the unit tests use small made-up projects and answers.
- **It tests the SDK, not your app.** It can flag code that never runs.
- **It can miss calls.** If nothing tells the type of an object, a call with a common name, such as `send` or `from`, is listed only if the rest of the line looks like the SDK. A call in the markup of a Vue, Svelte or Astro file is not seen. None of the 2,657 such files that I looked at had one. A package that uses the SDK only through another package in the same repo is named, but not checked.
- **The type check finds renamed and removed functions, not changed behaviour.** Run your own tests after `--fix`.
- **JavaScript SDK and testnet only.** Each run asks the testnet faucet for about a dozen accounts. If the faucet is busy, you get the recorded answer.
- **Used on macOS and Linux.** Not tried on Windows.

## Layout

| Path | What it is |
|---|---|
| `src/` | The tool. [AGENTS.md](AGENTS.md) lists the files in the order of a run |
| `contracts/canary/` | The contract that makes the new kinds of transactions, in Rust. `wasm/` has the built file |
| `examples/coffee-shop/` | The sample app, broken on purpose |
| `web/` | The page with the live payment |
| `test/` | Unit tests: `npm test`, no network needed |
| `metrics/` | The measurements behind this README, and the planted faults |
| `action.yml` | The GitHub Action |

## How it was made

AI coding agents wrote the code, directed by a person: Claude built it, and Kimi and a separate Claude session reviewed it. The tests, the live runs and the planted faults are there so that you don't have to take their word for it.

MIT licence, see [LICENSE](LICENSE). Not affiliated with the Stellar Development Foundation.
