// Makes one fresh transaction of each kind that the 2026 upgrades added, using the current SDK.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  Address, Asset, authorizeEntry, buildWithDelegatesEntry, contract, Contract, encodeMuxedContractAddress, hash,
  Keypair, nativeToScVal, Operation, rpc, StrKey, TransactionBuilder, xdr,
} from '@stellar/stellar-sdk';
import { finalStatus, fund, NetworkProblem, PASSPHRASE, RPC_URL } from './network.js';

export interface Shape { id: 'muxed' | 'delegated' | 'shared'; cap: string; what: string; hash: string }
export interface CanaryRun { contractId: string; owner: string; shapes: Shape[] }

const WASM = new URL('../../wasm/stillworks_canary.wasm', import.meta.url);
const server = new rpc.Server(RPC_URL);
const xlm = Asset.native().contractId(PASSPHRASE);
const address = (a: string) => Address.fromString(a).toScVal();
const amount = (xlmAmount: number) => nativeToScVal(BigInt(xlmAmount) * 10_000_000n, { type: 'i128' });

type Op = Parameters<TransactionBuilder['addOperation']>[0];

async function build(source: Keypair, operation: Op) {
  const account = await server.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: '2000000', networkPassphrase: PASSPHRASE })
    .addOperation(operation).setTimeout(120).build();
}

async function send(source: Keypair, operation: Op): Promise<string> {
  const tx = await server.prepareTransaction(await build(source, operation));
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new NetworkProblem(`testnet refused a canary transaction (${sent.hash})`);
  if ((await finalStatus(sent.hash)) !== 'SUCCESS') throw new Error(`canary transaction ${sent.hash} failed`);
  return sent.hash;
}

/** The canary account pays, and its owner approves on its behalf (CAP-71). */
async function payAsDelegate(source: Keypair, owner: Keypair, canary: string): Promise<string> {
  const operation = new Contract(xlm).call('transfer', address(canary), address(owner.publicKey()), amount(1));
  const draft = await build(source, operation);
  const simulated = await server.simulateTransaction(draft);
  if (!rpc.Api.isSimulationSuccess(simulated)) throw new Error(`canary simulation: ${simulated.error}`);
  const validUntilLedgerSeq = simulated.latestLedger + 100;
  const auth = await Promise.all((simulated.result?.auth ?? []).map((entry) =>
    authorizeEntry(
      buildWithDelegatesEntry({ entry, validUntilLedgerSeq, delegates: [{ address: owner.publicKey() }] }),
      owner, validUntilLedgerSeq, PASSPHRASE, owner.publicKey(),
    )));
  const { func } = draft.operations[0] as unknown as { func: xdr.HostFunction };
  return send(source, Operation.invokeHostFunction({ func, auth }));
}

export async function runCanary(): Promise<CanaryRun> {
  const owner = Keypair.random();
  const helper = Keypair.random();
  await Promise.all([fund(owner.publicKey()), fund(helper.publicKey())]);

  const wasm = readFileSync(WASM);
  const wasmHash = hash(wasm);
  const uploaded = await server.getContractWasmByHash(Buffer.from(wasmHash)).then(() => true, () => false);
  if (!uploaded) await send(owner, Operation.uploadContractWasm({ wasm }));

  const salt = randomBytes(32);
  await send(owner, Operation.createCustomContract({
    address: Address.fromString(owner.publicKey()), wasmHash, salt, constructorArgs: [address(owner.publicKey())],
  }));
  const contractId = contractIdFor(owner.publicKey(), salt);
  const canary = new Contract(contractId);

  const customer = encodeMuxedContractAddress(contractId, '1042');
  const muxed = await send(owner, canary.call('pay', address(xlm), address(owner.publicKey()),
    nativeToScVal(customer, { type: 'address' }), amount(5)));
  const [delegated, shared] = await Promise.all([
    payAsDelegate(helper, owner, contractId),
    send(owner, canary.call('share', xdr.ScVal.scvBytes(randomBytes(32)))),
  ]);
  return {
    contractId, owner: owner.publicKey(),
    shapes: [
      { id: 'muxed', cap: 'CAP-84', what: 'a payment to a contract address with a customer number (W...)', hash: muxed },
      { id: 'delegated', cap: 'CAP-71', what: 'a payment approved by a delegate of a smart account', hash: delegated },
      { id: 'shared', cap: 'CAP-85', what: 'a new contract that shares another contract\'s code', hash: shared },
    ],
  };
}

function contractIdFor(deployer: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(PASSPHRASE)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
      new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(deployer).toScAddress(), salt })),
  }));
  return StrKey.encodeContract(hash(preimage.toXdr()));
}
