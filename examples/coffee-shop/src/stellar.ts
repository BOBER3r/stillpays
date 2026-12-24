import { Networks, rpc } from '@stellar/stellar-sdk';

export const network = Networks.TESTNET;
export const server = new rpc.Server('https://soroban-testnet.stellar.org');
