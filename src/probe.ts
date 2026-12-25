// The checks for one SDK version. Every check does what an app does:
// send a payment, read its result, list what happened on the network.
import { type CheckId, CHECKS } from './checks.js';
import { HORIZON_URL, isNetworkError, outcome, PASSPHRASE, rawRpc, RPC_URL, sendWhenReady, sleep } from './network.js';
import type { CanaryRun } from './canary.js';

/** Secret keys of two funded testnet accounts, and the address of a third. */
export interface Accounts { payer: string; classicPayer: string; shop: string }

/** `api` holds the SDK functions a check covers, as `Class.method`. The scanner looks for the same names. */
export interface Check { id: string; api: string[]; what: string; ok: boolean; error?: string; network?: boolean; absent?: boolean; field?: boolean }
/** What the checks need. SDK types differ between versions, and this file has to run on all of them. */
export interface ProbeInput {
  S: any;
  accounts: Accounts;
  /** The canary contract's code. */
  wasm: Uint8Array;
  /** Tells if this SDK version's types promise a field of an event. */
  typesMention: (field: string) => boolean;
}

/** This SDK version does not have the function yet, so no app on it can use it. */
const ABSENT = Symbol('absent');
/** The SDK could not read an answer, or a field is gone. Asking again gives the same answer. */
const FINAL = /union switch|XDR|unknown \w+ member|unsupported address|no longer sends/i;

const expect = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };

/** Event fields that Stellar RPC removed in versions 23 and 30, while many SDK versions still list them. */
const REMOVED_FIELDS = ['pagingToken', 'inSuccessfulContractCall'] as const;

/** `onPaid` gets the payment's hash as soon as the network has it. The other checks wait for the canary's transactions. */
export async function probe({ S, accounts, wasm, typesMention }: ProbeInput, made: Promise<CanaryRun>, onPaid: (hash: string) => void): Promise<Check[]> {
  /** SDKs before 11 cannot talk to contracts. For them only the Horizon checks apply. */
  const Rpc = S.rpc ?? S.SorobanRpc;
  const server = Rpc && new Rpc.Server(RPC_URL);
  const horizon = new (S.Horizon.Server ?? S.Server)(HORIZON_URL);
  const payer = S.Keypair.fromSecret(accounts.payer);
  const classicPayer = S.Keypair.fromSecret(accounts.classicPayer);
  const xlm: string = Rpc && S.Asset.native().contractId(PASSPHRASE);

  async function check(id: CheckId, run: () => Promise<unknown>): Promise<Check> {
    const base = { id, ...CHECKS[id] };
    if (!Rpc && !id.startsWith('horizon')) return { ...base, ok: true, absent: true };
    let error: unknown;
    for (let attempt = 0; attempt < 7; attempt++) { // longer than one ledger, because servers can be that far apart
      try {
        return { ...base, ok: true, absent: (await run()) === ABSENT };
      } catch (caught) {
        error = caught;
        if (FINAL.test(String(caught))) break;
        await sleep(1500);
      }
    }
    const message = String((error as Error)?.message ?? error).split('\n')[0]!.slice(0, 160);
    return { ...base, ok: false, error: message, network: isNetworkError(error) };
  }

  // 1. The payment. Once it is sent, a repeat only looks at the outcome.
  let hash = '';
  async function pay(): Promise<void> {
    const account = await server.getAccount(payer.publicKey());
    const draft = new S.TransactionBuilder(account, { fee: '1000000', networkPassphrase: PASSPHRASE })
      .addOperation(new S.Contract(xlm).call('transfer',
        new S.Address(payer.publicKey()).toScVal(),
        new S.Address(accounts.shop).toScVal(),
        S.nativeToScVal(250_000_000n, { type: 'i128' })))
      .setTimeout(120).build();
    const tx = await server.prepareTransaction(draft);
    tx.sign(payer);
    const sent = await sendWhenReady<{ status: string; hash: string }>(() => server.sendTransaction(tx));
    expect(sent.status !== 'ERROR', 'the network rejected the payment');
    hash = sent.hash;
  }
  const paid = await check('payment', async () => {
    if (!hash) await pay();
    expect((await outcome(hash)).status === 'SUCCESS', 'the payment failed on the network');
  });
  if (!paid.ok) return [paid];
  onPaid(hash);

  // 2. What an app does next. Lists start at the canary's ledgers, so the answer does not depend on strangers.
  const canary = await made;
  const canaryLedgers = [...new Set(canary.shapes.map((shape) => shape.ledger))];
  const clientOptions = S.contract && {
    rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, publicKey: payer.publicKey(), ...S.contract.basicNodeSigner(payer, PASSPHRASE),
  };
  return Promise.all([
    paid,
    check('own-result', async () => {
      const read = await server.getTransaction(hash);
      expect(read.status === 'SUCCESS', `status ${read.status}`);
      const polled = await server.pollTransaction?.(hash) ?? read;
      expect(polled.status === 'SUCCESS', `status ${polled.status}`);
    }),
    check('client-send', async () => {
      if (!clientOptions) return ABSENT;
      const call = await S.contract.AssembledTransaction.build({
        ...clientOptions, contractId: xlm, method: 'transfer',
        args: [payer.publicKey(), accounts.shop].map((a) => new S.Address(a).toScVal()).concat(S.nativeToScVal(1n, { type: 'i128' })),
        parseResultXdr: () => 'done',
      });
      expect((await call.signAndSend()).result === 'done', 'no result');
    }),
    check('client', async () => {
      if (!clientOptions) return ABSENT;
      const { Client } = S.contract;
      const options = { ...clientOptions, contractId: canary.contractId };
      const clients = await Promise.all([
        Client.from(options), Client.fromWasm(wasm, options), Client.fromWasmHash(canary.wasmHash, options, 'hex'),
      ]);
      for (const client of clients) {
        const { result: owner } = await client.owner();
        expect(owner === canary.owner, `owner ${owner}`);
      }
    }),
    check('latest-ledger', async () => {
      expect((await server.getLatestLedger()).sequence > 0, 'no sequence');
    }),
    check('account', async () => {
      expect((await server.getAccount(payer.publicKey())).accountId() === payer.publicKey(), 'wrong account');
    }),
    check('airdrop', async () => {
      const publicKey = S.Keypair.random().publicKey();
      expect((await server.requestAirdrop(publicKey)).accountId() === publicKey, 'wrong account');
    }),
    check('events', async () => {
      const filters = [{ type: 'contract', contractIds: [xlm] }];
      const { events } = await server.getEvents({ startLedger: canary.eventLedger, filters, limit: 1000 });
      expect(events.length > 0, 'no events');
    }),
    ...REMOVED_FIELDS.map((field) => check(`field-${field}`, async () => {
      if (!typesMention(field)) return ABSENT;
      const { events } = await rawRpc('getEvents', { startLedger: canary.eventLedger, filters: [{ type: 'contract' }], pagination: { limit: 1 } });
      expect(field in events[0], 'the network no longer sends it, so it is always undefined');
    })),
    check('transactions', async () => {
      if (!server.getTransactions) return ABSENT;
      for (const startLedger of canaryLedgers) {
        const { transactions } = await server.getTransactions({ startLedger, pagination: { limit: 200 } });
        expect(transactions.length > 0, 'no transactions');
      }
    }),
    check('ledgers', async () => {
      if (!server.getLedgers) return ABSENT;
      for (const startLedger of canaryLedgers) {
        const { ledgers } = await server.getLedgers({ startLedger, pagination: { limit: 1 } });
        expect(ledgers.length > 0, 'no ledgers');
      }
    }),
    check('contract-data', async () => {
      const key = S.xdr.ScVal.scvLedgerKeyContractInstance();
      expect((await server.getContractData(canary.contractId, key)).key, 'no entry');
    }),
    check('horizon-account', async () => {
      expect((await horizon.loadAccount(payer.publicKey())).balances.length > 0, 'no balances');
    }),
    check('horizon-payment', async () => {
      const source = await horizon.loadAccount(classicPayer.publicKey());
      const payment = new S.TransactionBuilder(source, { fee: '10000', networkPassphrase: PASSPHRASE })
        .addOperation(S.Operation.payment({ destination: accounts.shop, asset: S.Asset.native(), amount: '1' }))
        .setTimeout(60).build();
      payment.sign(classicPayer);
      expect((await horizon.submitTransaction(payment)).successful, 'not successful');
    }),
    check('horizon-history', async () => {
      for (const list of [horizon.payments(), horizon.transactions()]) {
        expect((await list.forAccount(payer.publicKey()).call()).records.length > 0, 'no records');
      }
    }),
    ...canary.shapes.map((shape) => check(`read-${shape.id}`, async () => {
      const { status } = await server.getTransaction(shape.hash);
      expect(status === 'SUCCESS', `status ${status}`);
    })),
    check('open-transaction', async () => {
      const open = S.TransactionBuilder.fromXDR ? 'fromXDR' : 'fromXdr';
      for (const shape of canary.shapes) {
        const { envelopeXdr } = await rawRpc('getTransaction', { hash: shape.hash });
        expect(S.TransactionBuilder[open](envelopeXdr, PASSPHRASE).operations.length === 1, 'no operation');
      }
    }),
    check('address', async () => {
      expect(S.scValToNative(new S.Address(canary.customer).toScVal()) === canary.customer, 'it came back as another address');
    }),
  ]);
}
