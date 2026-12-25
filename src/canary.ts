// Makes one fresh transaction of each kind that the 2026 upgrades added, using the current SDK.
import {
  Address, Asset, authorizeEntry, buildWithDelegatesEntry, Claimant, Contract, encodeMuxedContractAddress, hash,
  Keypair, nativeToScVal, Operation, rpc, StrKey, type Transaction, TransactionBuilder, xdr,
} from '@stellar/stellar-sdk';
import { fund, NetworkProblem, outcome, PASSPHRASE, RPC_URL, sendWhenReady, whenCaughtUp } from './network.js';

export interface Shape { id: 'muxed' | 'delegated' | 'shared'; cap: string; hash: string; ledger: number }
export interface CanaryRun { contractId: string; owner: string; shapes: Shape[];
  /** Holds an event that names a claimable balance. SDKs before 14 do not know that kind of address. */
  eventLedger: number;
  /** A W... address: this run's contract with a customer number. */
  customer: string;
  wasmHash: string }

const server = new rpc.Server(RPC_URL);
const xlm = Asset.native().contractId(PASSPHRASE);
const address = (a: string) => Address.fromString(a).toScVal();
const random = () => crypto.getRandomValues(Buffer.alloc(32));
const amount = (xlmAmount: number) => nativeToScVal(BigInt(xlmAmount) * 10_000_000n, { type: 'i128' });

type Op = Parameters<TransactionBuilder['addOperation']>[0];

async function build(source: Keypair, operation: Op) {
  const account = await server.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: '2000000', networkPassphrase: PASSPHRASE })
    .addOperation(operation).setTimeout(120).build();
}

type Sent = { hash: string; ledger: number };

const call = async (source: Keypair, operation: Op) => submit(source, await whenCaughtUp(async () => server.prepareTransaction(await build(source, operation))));

async function submit(source: Keypair, tx: Transaction): Promise<Sent> {
  tx.sign(source);
  const sent = await sendWhenReady(() => server.sendTransaction(tx));
  if (sent.status === 'ERROR') throw new NetworkProblem(`testnet refused a canary transaction (${sent.hash})`);
  const { status, ledger } = await outcome(sent.hash);
  if (status !== 'SUCCESS') throw new Error(`canary transaction ${sent.hash} failed`);
  return { hash: sent.hash, ledger };
}

/** The canary account pays, and its owner approves on its behalf (CAP-71). */
async function payAsDelegate(source: Keypair, owner: Keypair, canary: string): Promise<Sent> {
  const operation = new Contract(xlm).call('transfer', address(canary), address(owner.publicKey()), amount(1));
  const { draft, simulated } = await whenCaughtUp(async () => {
    const draft = await build(source, operation);
    const simulated = await server.simulateTransaction(draft);
    if (!rpc.Api.isSimulationSuccess(simulated)) throw new Error(`canary simulation: ${simulated.error}`);
    return { draft, simulated };
  });
  const validUntilLedgerSeq = simulated.latestLedger + 100;
  const auth = await Promise.all((simulated.result?.auth ?? []).map((entry) =>
    authorizeEntry(
      buildWithDelegatesEntry({ entry, validUntilLedgerSeq, delegates: [{ address: owner.publicKey() }] }),
      owner, validUntilLedgerSeq, PASSPHRASE, owner.publicKey(),
    )));
  const { func } = draft.operations[0] as unknown as { func: xdr.HostFunction };
  return call(source, Operation.invokeHostFunction({ func, auth }));
}

/** `wasm` is the canary contract's code. */
export async function runCanary(wasm: Uint8Array): Promise<CanaryRun> {
  const owner = Keypair.random();
  const helper = Keypair.random();
  await Promise.all([fund(owner.publicKey()), fund(helper.publicKey())]);

  const claimable = Operation.createClaimableBalance({ asset: Asset.native(), amount: '1', claimants: [new Claimant(owner.publicKey())] });
  const [contractId, event] = await Promise.all([deploy(owner, wasm), whenCaughtUp(() => build(helper, claimable)).then((tx) => submit(helper, tx))]);
  const canary = new Contract(contractId);

  const customer = encodeMuxedContractAddress(contractId, '1042');
  const muxed = await call(owner, canary.call('pay', address(xlm), address(owner.publicKey()),
    nativeToScVal(customer, { type: 'address' }), amount(5)));
  const [delegated, shared] = await Promise.all([
    payAsDelegate(helper, owner, contractId),
    call(owner, canary.call('share', xdr.ScVal.scvBytes(random()))),
  ]);
  return {
    contractId, owner: owner.publicKey(), eventLedger: event.ledger, customer, wasmHash: Buffer.from(hash(wasm)).toString('hex'),
    shapes: [
      { id: 'muxed', cap: 'CAP-84', ...muxed },
      { id: 'delegated', cap: 'CAP-71', ...delegated },
      { id: 'shared', cap: 'CAP-85', ...shared },
    ],
  };
}

/** Deploys a copy of the canary contract that belongs to this run. */
async function deploy(owner: Keypair, wasm: Uint8Array): Promise<string> {
  const wasmHash = hash(wasm);
  const uploaded = await server.getContractWasmByHash(Buffer.from(wasmHash)).then(() => true, () => false);
  if (!uploaded) await call(owner, Operation.uploadContractWasm({ wasm }));

  const salt = random();
  await call(owner, Operation.createCustomContract({
    address: Address.fromString(owner.publicKey()), wasmHash, salt, constructorArgs: [address(owner.publicKey())],
  }));
  return contractIdFor(owner.publicKey(), salt);
}

function contractIdFor(deployer: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(PASSPHRASE)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
      new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(deployer).toScAddress(), salt })),
  }));
  return StrKey.encodeContract(hash(preimage.toXdr()));
}
