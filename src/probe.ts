// Runs in its own process, against one installed SDK version. Every check does what an app does:
// send a payment, read its result, list what happened on the network.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { HORIZON_URL, isNetworkError, outcome, PASSPHRASE, rawRpc, RPC_URL, sleep } from './network.js';
import type { CanaryRun } from './canary.js';

export interface ProbeInput {
  sdkDir: string;
  sdkName: string;
  payer: string;
  classicPayer: string;
  shop: string;
  canary: CanaryRun;
}

/** `api` holds the SDK functions a check covers, as `Class.method`. The scanner looks for the same names. */
export interface Check { id: string; api: string[]; what: string; ok: boolean; error?: string; network?: boolean; absent?: boolean; field?: boolean }
export interface ProbeResult { payment: { hash: string }; checks: Check[] }

const input = JSON.parse(process.argv[2]!) as ProbeInput;
// SDK types differ between versions, and this file has to run on all of them.
const S: any = createRequire(`${input.sdkDir}/`)(input.sdkName);
const Rpc = S.rpc ?? S.SorobanRpc;
const server = new Rpc.Server(RPC_URL);
const horizon = new S.Horizon.Server(HORIZON_URL);
const payer = S.Keypair.fromSecret(input.payer);
const classicPayer = S.Keypair.fromSecret(input.classicPayer);
/** This SDK version does not have the function yet, so no app on it can use it. */
const ABSENT = Symbol('absent');

async function check(id: string, api: string[], what: string, run: () => Promise<unknown>): Promise<Check> {
  const base = { id, api, what };
  let error: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return { ...base, ok: true, absent: (await run()) === ABSENT };
    } catch (caught) {
      error = caught;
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

// 1. The payment. It is sent once; everything after it only reads.
const xlm = new S.Contract(S.Asset.native().contractId(PASSPHRASE));
const account = await server.getAccount(payer.publicKey());
const draft = new S.TransactionBuilder(account, { fee: '1000000', networkPassphrase: PASSPHRASE })
  .addOperation(xlm.call('transfer',
    new S.Address(payer.publicKey()).toScVal(),
    new S.Address(input.shop).toScVal(),
    S.nativeToScVal(250_000_000n, { type: 'i128' })))
  .setTimeout(120).build();
const tx = await server.prepareTransaction(draft);
tx.sign(payer);
const sent = await server.sendTransaction(tx);
if ((await outcome(sent.hash)).status !== 'SUCCESS') throw new Error('the network rejected the payment');

// 2. What an app does next. Lists start at the canary's ledgers, so the answer does not depend on strangers.
const canaryLedgers = [...new Set(input.canary.shapes.map((shape) => shape.ledger))];
const clientOptions = S.contract && {
  rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, publicKey: payer.publicKey(), ...S.contract.basicNodeSigner(payer, PASSPHRASE),
};
const checks = await Promise.all([
  check('own-result', ['RpcServer.getTransaction', 'RpcServer.pollTransaction'], 'read the result of its own payment', async () => {
    const read = await server.getTransaction(sent.hash);
    expect(read.status === 'SUCCESS', `status ${read.status}`);
  }),
  check('client-send', ['AssembledTransaction.signAndSend'], 'send a contract call with signAndSend', async () => {
    if (!clientOptions) return ABSENT;
    const call = await S.contract.AssembledTransaction.build({
      ...clientOptions, contractId: S.Asset.native().contractId(PASSPHRASE), method: 'transfer',
      args: [payer.publicKey(), input.shop].map((a) => new S.Address(a).toScVal()).concat(S.nativeToScVal(1n, { type: 'i128' })),
      parseResultXdr: () => 'done',
    });
    expect((await call.signAndSend()).result === 'done', 'no result');
  }),
  check('client', ['Client.from'], 'open a contract that accepts W... addresses with contract.Client', async () => {
    if (!clientOptions) return ABSENT;
    const client = await S.contract.Client.from({ ...clientOptions, contractId: input.canary.contractId });
    const { result: owner } = await client.owner();
    expect(owner === input.canary.owner, `owner ${owner}`);
  }),
  check('latest-ledger', ['RpcServer.getLatestLedger'], 'ask for the latest ledger', async () => {
    expect((await server.getLatestLedger()).sequence > 0, 'no sequence');
  }),
  check('events', ['RpcServer.getEvents'], 'list contract events', async () => {
    const filters = [{ type: 'contract', contractIds: [S.Asset.native().contractId(PASSPHRASE)] }];
    const { events } = await server.getEvents({ startLedger: input.canary.eventLedger, filters, limit: 1000 });
    expect(events.length > 0, 'no events');
  }),
  ...REMOVED_FIELDS.map(async (field): Promise<Check> => ({
    ...await check(`field-${field}`, [`EventResponse.${field}`], `read ${field} from an event`, async () => {
      if (!typesMention(field)) return ABSENT;
      const { events } = await rawRpc('getEvents', { startLedger: input.canary.eventLedger, filters: [{ type: 'contract' }], pagination: { limit: 1 } });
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
    expect((await server.getContractData(input.canary.contractId, key)).key, 'no entry');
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
    expect((await horizon.payments().forAccount(payer.publicKey()).call()).records.length > 0, 'no payments');
  }),
  ...input.canary.shapes.map((shape) =>
    check(`read-${shape.id}`, ['RpcServer.getTransaction', 'RpcServer.pollTransaction'], `read ${shape.what}`, async () => {
      expect((await server.getTransaction(shape.hash)).status === 'SUCCESS', 'not successful');
    })),
]);
process.stdout.write(JSON.stringify({ payment: { hash: sent.hash }, checks } satisfies ProbeResult));
