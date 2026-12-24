# Stillworks

**Does your Stellar app still work after the latest network upgrades?**

Stellar's network upgrades keep adding to its transaction format: Protocol 23 in September 2025, then Protocols 27, 28 and
30 in 2026. An app on an older `@stellar/stellar-sdk` still sends payments, but it may no longer read the result. This is
what the sample app in this repo does today:

```
Buying a coffee for 25 XLM...
The app says:     Payment failed, please try again. (Bad union switch: 4)
The network says: the shop received 25 XLM.
```

The customer pays, sees an error, and may pay again.

Stillworks tells you in about half a minute whether your app has this problem. It installs the exact SDK version from your
lockfile, sends a real testnet payment with it, and checks what that version can still read. Then it shows the lines in your
code that use what failed, and can make the smallest upgrade that works.

It is for anyone who maintains a JavaScript or TypeScript app on Stellar.

## Try it

You need Node 22.12 or newer. No wallet, no keys, no account.

```bash
git clone https://github.com/BOBER3r/stillworks && cd stillworks && npm ci
npm run demo
```

The demo buys a coffee with the sample app, shows it fail, then finds the reason:

```
BROKEN  coffee-shop uses functions that fail on SDK 13.3.0

  The payment goes through, but the app gets an error instead of the result. A user may pay again.
    src/pay.ts:22  let result = await server.getTransaction(hash);
    src/pay.ts:25  result = await server.getTransaction(hash);

  Fix: upgrade to 16.4.1, the smallest version that passed every check
  Stillworks can change 1 line:
    package.json:9  "@stellar/stellar-sdk": "13.3.0" -> "@stellar/stellar-sdk": "^16.4.1"
```

Below that it lists every check, with a link to the payment it made.

Check your own app, or any public one:

```bash
npm run check -- ../my-app
npm run check -- https://github.com/someone/their-app
```

Add `--fix` to apply the upgrade, or `--json` for scripts.

| Answer | Meaning | Exit code |
|---|---|---|
| WORKS | Your code uses nothing that fails | 0 |
| BROKEN | A line in your code uses something that always fails | 1 |
| AT RISK | A line fails on some data, such as a new kind of transaction | 1 |
| CHECK BY HAND | Stillworks cannot follow a line or a file that may be affected | 2 |
| COULD NOT TEST | The network or the test itself did not finish | 2 |

To run it every week on GitHub, add this workflow:

```yaml
on: { schedule: [{ cron: '0 6 * * 1' }], workflow_dispatch: }
jobs:
  stillworks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: BOBER3r/stillworks@main
```

## How it decides

1. **Same test, two versions.** Every check runs on your SDK version and on the current one, against the same transactions.
   A check fails only if your version fails and the current one passes. If the network is down, the answer is "could not test".
2. **Real transactions.** Each run deploys its own copy of a small [canary contract](contracts/canary/src/lib.rs) and makes one
   transaction of each kind that 2026 added: payments to `W...` addresses (CAP-84), approvals by a delegate (CAP-71) and
   contracts that share code (CAP-85). So a result does not depend on what strangers did on testnet that minute.
3. **Your code, by type.** It type-checks your source against the SDK version it tested, so `getTransaction` on some other
   library's object is not a match. Lines it can only match by name are marked "check by hand".
4. **The smallest upgrade.** `--fix` goes to 16.4.1, the oldest supported line, because it needs the fewest changes. It rewrites
   imports and names that moved, type-checks the result in memory, and lists what is left for you. It writes only files that
   are committed in Git, so you can always undo it.

It never runs your app's code. The SDK comes from the npm registry only, with install scripts off, and does not see your
environment variables.

## See it in a browser

```bash
npm ci --prefix web && npm start --prefix web    # then open http://localhost:4173
```

The [page](web/src/main.ts) runs the sample app's own payment code twice, once with SDK 13.3.0 and once with 16.4.1. Every
click is a real testnet payment. The receipt comes straight from the network, not from the app. No wallet needed.

## What breaks

Measured on testnet on 24 December 2026, compared with 17.5.0:

| SDK version | Reading its own payment | Token events | Latest ledger | Transactions of the new kinds |
|---|---|---|---|---|
| 12.3, 13.3 | fails | fails | works | fails |
| 14.6 | works | works | works | fails |
| 15.1 | works | works | fails | fails |
| 16.1, 17.0.1 | works | works | fails | some fail |
| 16.4.1, 17.4, 17.5 | works | works | works | works |

Two more breaks give no error at all. The network stopped sending `pagingToken` and, since protocol 30,
`inSuccessfulContractCall` on events, though many SDK versions still promise them. Code that keeps only events where the second
one is true now drops every event.

Mainnet has the same problem. Read-only, the same day: 12.3.0 and 13.3.0 failed to read 12 of 12 recent transactions and
10 of 10 full pages of XLM events. 14.6.1 read all of them.

Which upgrade did what:

- **Protocol 23 (3 September 2025)** put payment results in a new format, which SDK 13 and older cannot read. This is the
  failure in the demo.
- **Protocols 27, 28 and 30 (July, September and November 2026)** added delegated approvals, contracts that share code and
  `W...` addresses. An SDK from before each one cannot read those transactions, even when it reads its own payments well.

The dates are from [Stellar's version list](https://developers.stellar.org/docs/networks/software-versions).

## How common it is

I ran this version on 57 public Stellar projects on 24 December 2026:

| Broken | At risk | Check by hand | Works |
|---|---|---|---|
| 11 | 20 | 7 | 19 |

I read the code behind all 11 broken ones. 10 are real. One is a false alarm: a fallback that never runs. I did not run those
apps, and I do not name them here.

I also tried the fix on copies of three of them. Their own type checks then showed 9 new errors. Stillworks had listed all 9.

## Proof on testnet

| What | Transaction |
|---|---|
| Canary contract | [`CABKX6KY...LXMQNP`](https://stellar.expert/explorer/testnet/contract/CABKX6KYL3NNVSRSKJQAJC5ON5I5HKXZR3KRJMVRFKGYGL3EIGLXMQNP) |
| Payment to a `W...` address (CAP-84) | [`6326f173...`](https://stellar.expert/explorer/testnet/tx/6326f173a2072fcda5bbbf9e105314dfcefdbdaf39204a0c1c0805249e1314be) |
| Approval by a delegate (CAP-71) | [`65f52ab6...`](https://stellar.expert/explorer/testnet/tx/65f52ab65889b8b5752d9f003ce1805e421b90d23a1102b08e7ff1bf57f89865) |
| Contract that shares code (CAP-85) | [`c794831c...`](https://stellar.expert/explorer/testnet/tx/c794831cdd70920360de35311a2fbf1df1b52ffa6be499671b25730d702ab6c1) |

Testnet is wiped from time to time, so these links can stop working. Every run makes new ones and prints a link to its payment.

## Limits

- Nothing is mocked in the tool. The unit tests use small made-up projects.
- It tests the SDK, not your app. It can flag code that never runs, and it cannot see a call it has no type or name for.
- It covers the JavaScript SDK only, and it tests on testnet only.
- An app that uses the SDK only through another package, or through generated bindings that are not in the folder, can look
  fine when it is not.
- The type check finds renamed and removed functions. It cannot find changed behaviour, so run your own tests after `--fix`.
- It asks the testnet faucet for about a dozen accounts per run. If the faucet is busy, it says "could not test".
- Used on macOS and Linux. Not tried on Windows.

## Work on it

```bash
npm test                               # unit tests, no network
cd contracts/canary && cargo test      # contract tests
```

[AGENTS.md](AGENTS.md) explains the layout and how to rebuild the contract. MIT licence.
