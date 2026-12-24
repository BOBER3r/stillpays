# Stillworks

**Does your Stellar app still work after this year's upgrades?**

Stellar changed its transaction format several times in 2026. Apps on an older `@stellar/stellar-sdk` still send payments,
but many can no longer read the result. This is what the sample app in this repo does today:

```
Buying a coffee for 25 XLM...
The app says:     Payment failed, please try again. (Bad union switch: 4)
The network says: the shop received 25 XLM.
```

The customer pays, sees an error, and may pay again.

Stillworks tells you in about a minute whether your app has this problem. It installs the exact SDK version from your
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
  BROKEN   read the result of its own payment - Bad union switch: 4
  ...
  The payment goes through, but the app gets an error instead of the result. A user may pay again.
    src/pay.ts:22  let result = await server.getTransaction(hash);

  Stillworks can change 1 line:
    package.json:9  "@stellar/stellar-sdk": "13.3.0" -> "@stellar/stellar-sdk": "^16.4.1"
```

Check your own app, or any public one:

```bash
npm run check -- ../my-app
npm run check -- https://github.com/someone/their-app
```

Add `--fix` to apply the upgrade, or `--json` for scripts. The exit code is 0 if everything works, 1 if something is broken,
and 2 if it could not test.

## How it decides

1. **Same test, two versions.** Every check runs on your SDK version and on the current one, against the same transactions.
   It says "broken" only if yours fails and the current one passes. If both fail, or the network is down, it says "untested".
2. **Real transactions.** Each run deploys its own copy of a small [canary contract](contracts/canary/src/lib.rs) and makes one
   transaction of each kind that 2026 added: payments to `W...` addresses (CAP-84), approvals by a delegate (CAP-71) and
   contracts that share code (CAP-85). So a result does not depend on what strangers did on testnet that minute.
3. **Your code, by type.** It type-checks your source against the SDK version it tested, so `getTransaction` on some other
   library's object is not a match. Lines it can only match by name are marked "check by hand".
4. **The smallest upgrade.** `--fix` goes to 16.4.1, the oldest supported line, because it needs the fewest changes. It rewrites
   imports and names that moved, type-checks the result in memory, and lists what is left for you. It does not touch files
   with uncommitted changes.

It never runs your app's code. The SDK comes from the npm registry only, with install scripts off.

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

## How common it is

I ran the code scan on 57 public Stellar projects. 30 of them call a function that fails on their locked version. I read the
code behind 10 hits that should affect every user: 9 were real and 1 was a false alarm, a fallback that never runs. I did not
run those apps, and I do not name them here.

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
- The type check finds renamed and removed functions. It cannot find changed behaviour, so run your own tests after `--fix`.
- It asks the testnet faucet for a few accounts per run. If the faucet is busy, it says "could not test".

## Work on it

```bash
npm test                               # unit tests, no network
cd contracts/canary && cargo test      # contract tests
```

[AGENTS.md](AGENTS.md) explains the layout and how to rebuild the contract. MIT licence.
