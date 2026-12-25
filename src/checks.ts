// Every check that the live test runs: which SDK functions it covers, as `Class.method`, and what an app does with them.
// The live test, the recorded results and the scanner all use this list.

/** The newest network version whose changes these checks know. */
export const KNOWN_PROTOCOL = 30;

const READ = ['RpcServer.getTransaction', 'RpcServer.pollTransaction'];

export const CHECKS = {
  payment: { api: ['RpcServer.sendTransaction', 'RpcServer.prepareTransaction', 'RpcServer.simulateTransaction'], what: 'send 25 test XLM' },
  'own-result': { api: READ, what: 'read the result of its own payment' },
  'client-send': { api: ['AssembledTransaction.signAndSend', 'AssembledTransaction.send'], what: 'send a contract call with contract.Client' },
  client: { api: ['Client.from', 'Client.fromWasm', 'Client.fromWasmHash'], what: 'open a contract that accepts W... addresses with contract.Client' },
  'latest-ledger': { api: ['RpcServer.getLatestLedger'], what: 'ask for the latest ledger' },
  account: { api: ['RpcServer.getAccount'], what: 'load an account' },
  airdrop: { api: ['RpcServer.requestAirdrop'], what: 'ask the testnet faucet for an account' },
  events: { api: ['RpcServer.getEvents'], what: 'list contract events' },
  'field-pagingToken': { api: ['EventResponse.pagingToken'], what: 'read pagingToken from an event', field: true },
  'field-inSuccessfulContractCall': { api: ['EventResponse.inSuccessfulContractCall'], what: 'read inSuccessfulContractCall from an event', field: true },
  transactions: { api: ['RpcServer.getTransactions'], what: 'list recent transactions' },
  ledgers: { api: ['RpcServer.getLedgers'], what: 'list recent ledgers' },
  'contract-data': { api: ['RpcServer.getContractData', 'RpcServer.getLedgerEntries'], what: 'read a contract\'s stored data' },
  'horizon-account': { api: ['HorizonServer.loadAccount'], what: 'load an account from Horizon' },
  'horizon-payment': { api: ['HorizonServer.submitTransaction'], what: 'send a classic payment through Horizon' },
  'horizon-history': { api: ['HorizonServer.payments', 'HorizonServer.transactions'], what: 'list an account\'s history from Horizon' },
  'read-muxed': { api: READ, what: 'read a payment to a contract address with a customer number (W...)' },
  'read-delegated': { api: READ, what: 'read a payment approved by a delegate of a smart account' },
  'read-shared': { api: READ, what: 'read a new contract that shares another contract\'s code' },
  /** SDK 17 renamed it and kept the old name, except in 17.0.0. */
  'open-transaction': { api: ['TransactionBuilder.fromXDR', 'TransactionBuilder.fromXdr'], what: 'open a transaction of a new kind that someone else made' },
  /** No function to look for: almost every app handles addresses, and only its owner knows if a W... address can reach it. */
  address: { api: [], what: 'create and show a W... address' },
} satisfies Record<string, { api: string[]; what: string; field?: true }>;

export type CheckId = keyof typeof CHECKS;
