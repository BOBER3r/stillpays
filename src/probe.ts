// Runs in its own process, against one installed SDK version. Every check does what an app does:
// send a payment, read its result, list what happened on the network.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { HORIZON_URL, isNetworkError, outcome, PASSPHRASE, rawRpc, RPC_URL, sendWhenReady, sleep } from './network.js';
import type { CanaryRun } from './canary.js';

export interface ProbeInput {
  sdkDir: string;
  sdkName: string;
  payer: string;
  classicPayer: string;
  shop: string;
}

/** `api` holds the SDK functions a check covers, as `Class.method`. The scanner looks for the same names. */
export interface Check { id: string; api: string[]; what: string; ok: boolean; error?: string; network?: boolean; absent?: boolean; field?: boolean }
/** One line of output: first the payment, later all checks. */
export interface ProbeLine { paid?: string; checks?: Check[] }

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const nextLine = async () => JSON.parse((await lines.next()).value!);
const print = (line: ProbeLine, then?: () => void) => process.stdout.write(`${JSON.stringify(line)}\n`, then);
/** Never returns. Some SDK versions keep a connection open, so the process has to end itself. */
const finish = (checks: Check[]) => new Promise<never>(() => print({ checks }, () => process.exit()));

const input: ProbeInput = await nextLine();
// SDK types differ between versions, and this file has to run on all of them.
const S: any = createRequire(`${input.sdkDir}/`)(input.sdkName);
/** SDKs before 11 cannot talk to contracts. For them only the Horizon checks apply. */
const Rpc = S.rpc ?? S.SorobanRpc;
const server = Rpc && new Rpc.Server(RPC_URL);
const horizon = new (S.Horizon.Server ?? S.Server)(HORIZON_URL);
const payer = S.Keypair.fromSecret(input.payer);
const classicPayer = S.Keypair.fromSecret(input.classicPayer);
const xlm: string = Rpc && S.Asset.native().contractId(PASSPHRASE);
/** This SDK version does not have the function yet, so no app on it can use it. */
const ABSENT = Symbol('absent');
/** The SDK could not read an answer. Asking again gives the same answer. */
const UNREADABLE = /union switch|XDR|unknown \w+ member/i;

async function check(id: string, api: string[], what: string, run: () => Promise<unknown>): Promise<Check> {
  const base = { id, api, what };
  if (!Rpc && !id.startsWith('horizon')) return { ...base, ok: true, absent: true };
  let error: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return { ...base, ok: true, absent: (await run()) === ABSENT };
    } catch (caught) {
      error = caught;
      if (UNREADABLE.test(String(caught))) break;
      await sleep(1500);
    }
  }
  const message = String((error as Error)?.message ?? error).split('\n')[0]!.slice(0, 160);
  return { ...base, ok: false, error: message, network: isNetworkError(error) };
}

const expect = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };

/** Event fields that Stellar RPC removed in versions 23 and 30, while many SDK versions still list them. */
const REMOVED_FIELDS = ['pagingToken', 'inSuccessfulContractCall'];

function typesMention(field: string): boolean {
  const main = createRequire(`${input.sdkDir}/`).resolve(input.sdkName);
  const types = join(dirname(main).replace(/cjs$/, 'esm'), 'rpc', 'api.d.ts');
  return new RegExp(`\\b${field}\\??:`).test(readFileSync(types, 'utf8'));
}

// 1. The payment. Once it is sent, a repeat only looks at the outcome.
let hash = '';
async function pay(): Promise<void> {
  const account = await server.getAccount(payer.publicKey());
  const draft = new S.TransactionBuilder(account, { fee: '1000000', networkPassphrase: PASSPHRASE })
    .addOperation(new S.Contract(xlm).call('transfer',
      new S.Address(payer.publicKey()).toScVal(),
      new S.Address(input.shop).toScVal(),
      S.nativeToScVal(250_000_000n, { type: 'i128' })))
    .setTimeout(120).build();
  const tx = await server.prepareTransaction(draft);
  tx.sign(payer);
  const sent = await sendWhenReady<{ status: string; hash: string }>(() => server.sendTransaction(tx));
  expect(sent.status !== 'ERROR', 'the network rejected the payment');
  hash = sent.hash;
}
const paid = await check('payment', ['RpcServer.sendTransaction', 'RpcServer.prepareTransaction', 'RpcServer.simulateTransaction'], 'send 25 test XLM', async () => {
  if (!hash) await pay();
  expect((await outcome(hash)).status === 'SUCCESS', 'the payment failed on the network');
});
if (!paid.ok) await finish([paid]);
print({ paid: hash });

// 2. What an app does next. Lists start at the canary's ledgers, so the answer does not depend on strangers.
const canary: CanaryRun = await nextLine();
const wasm = readFileSync(new URL('../../wasm/stillworks_canary.wasm', import.meta.url));
const canaryLedgers = [...new Set(canary.shapes.map((shape) => shape.ledger))];
const clientOptions = S.contract && {
  rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, publicKey: payer.publicKey(), ...S.contract.basicNodeSigner(payer, PASSPHRASE),
};
const checks = await Promise.all([
  paid,
  check('own-result', ['RpcServer.getTransaction', 'RpcServer.pollTransaction'], 'read the result of its own payment', async () => {
    const read = await server.getTransaction(hash);
    expect(read.status === 'SUCCESS', `status ${read.status}`);
    if (server.pollTransaction) expect((await server.pollTransaction(hash)).status === 'SUCCESS', 'pollTransaction did not find it');
  }),
  check('client-send', ['AssembledTransaction.signAndSend', 'AssembledTransaction.send'], 'send a contract call with contract.Client', async () => {
    if (!clientOptions) return ABSENT;
    const call = await S.contract.AssembledTransaction.build({
      ...clientOptions, contractId: xlm, method: 'transfer',
      args: [payer.publicKey(), input.shop].map((a) => new S.Address(a).toScVal()).concat(S.nativeToScVal(1n, { type: 'i128' })),
      parseResultXdr: () => 'done',
    });
    expect((await call.signAndSend()).result === 'done', 'no result');
  }),
  check('client', ['Client.from', 'Client.fromWasm', 'Client.fromWasmHash'], 'open a contract that accepts W... addresses with contract.Client', async () => {
    if (!clientOptions) return ABSENT;
    const { Client } = S.contract;
    const options = { ...clientOptions, contractId: canary.contractId };
    const clients = await Promise.all([
      Client.from(options), Client.fromWasm(wasm, options), Client.fromWasmHash(createHash('sha256').update(wasm).digest('hex'), options, 'hex'),
    ]);
    for (const client of clients) {
      const { result: owner } = await client.owner();
      expect(owner === canary.owner, `owner ${owner}`);
    }
  }),
  check('latest-ledger', ['RpcServer.getLatestLedger'], 'ask for the latest ledger', async () => {
    expect((await server.getLatestLedger()).sequence > 0, 'no sequence');
  }),
  check('account', ['RpcServer.getAccount'], 'load an account', async () => {
    expect((await server.getAccount(payer.publicKey())).accountId() === payer.publicKey(), 'wrong account');
  }),
  check('airdrop', ['RpcServer.requestAirdrop'], 'ask the testnet faucet for an account', async () => {
    const publicKey = S.Keypair.random().publicKey();
    expect((await server.requestAirdrop(publicKey)).accountId() === publicKey, 'wrong account');
  }),
  check('events', ['RpcServer.getEvents'], 'list contract events', async () => {
    const filters = [{ type: 'contract', contractIds: [xlm] }];
    const { events } = await server.getEvents({ startLedger: canary.eventLedger, filters, limit: 1000 });
    expect(events.length > 0, 'no events');
  }),
  ...REMOVED_FIELDS.map(async (field): Promise<Check> => ({
    ...await check(`field-${field}`, [`EventResponse.${field}`], `read ${field} from an event`, async () => {
      if (!typesMention(field)) return ABSENT;
      const { events } = await rawRpc('getEvents', { startLedger: canary.eventLedger, filters: [{ type: 'contract' }], pagination: { limit: 1 } });
      expect(field in events[0], 'the network no longer sends it, so it is always undefined');
    }),
    field: true,
  })),
  check('transactions', ['RpcServer.getTransactions'], 'list recent transactions', async () => {
    if (!server.getTransactions) return ABSENT;
    for (const startLedger of canaryLedgers) {
      const { transactions } = await server.getTransactions({ startLedger, pagination: { limit: 200 } });
      expect(transactions.length > 0, 'no transactions');
    }
  }),
  check('ledgers', ['RpcServer.getLedgers'], 'list recent ledgers', async () => {
    if (!server.getLedgers) return ABSENT;
    for (const startLedger of canaryLedgers) {
      const { ledgers } = await server.getLedgers({ startLedger, pagination: { limit: 1 } });
      expect(ledgers.length > 0, 'no ledgers');
    }
  }),
  check('contract-data', ['RpcServer.getContractData', 'RpcServer.getLedgerEntries'], 'read a contract\'s stored data', async () => {
    const key = S.xdr.ScVal.scvLedgerKeyContractInstance();
    expect((await server.getContractData(canary.contractId, key)).key, 'no entry');
  }),
  check('horizon-account', ['HorizonServer.loadAccount'], 'load an account from Horizon', async () => {
    expect((await horizon.loadAccount(payer.publicKey())).balances.length > 0, 'no balances');
  }),
  check('horizon-payment', ['HorizonServer.submitTransaction'], 'send a classic payment through Horizon', async () => {
    const source = await horizon.loadAccount(classicPayer.publicKey());
    const payment = new S.TransactionBuilder(source, { fee: '10000', networkPassphrase: PASSPHRASE })
      .addOperation(S.Operation.payment({ destination: input.shop, asset: S.Asset.native(), amount: '1' }))
      .setTimeout(60).build();
    payment.sign(classicPayer);
    expect((await horizon.submitTransaction(payment)).successful, 'not successful');
  }),
  check('horizon-history', ['HorizonServer.payments', 'HorizonServer.transactions'], 'list an account\'s history from Horizon', async () => {
    for (const list of [horizon.payments(), horizon.transactions()]) {
      expect((await list.forAccount(payer.publicKey()).call()).records.length > 0, 'no records');
    }
  }),
  ...canary.shapes.map((shape) =>
    check(`read-${shape.id}`, ['RpcServer.getTransaction', 'RpcServer.pollTransaction'], `read ${shape.what}`, async () => {
      expect((await server.getTransaction(shape.hash)).status === 'SUCCESS', 'not successful');
    })),
  check('open-transaction', ['TransactionBuilder.fromXDR'], 'open a transaction of a new kind that someone else made', async () => {
    for (const shape of canary.shapes) {
      const { envelopeXdr } = await rawRpc('getTransaction', { hash: shape.hash });
      expect(S.TransactionBuilder.fromXDR(envelopeXdr, PASSPHRASE).operations.length === 1, 'no operation');
    }
  }),
]);
await finish(checks);
