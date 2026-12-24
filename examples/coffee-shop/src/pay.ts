import { Address, Asset, Contract, type Keypair, nativeToScVal, TransactionBuilder } from '@stellar/stellar-sdk';
import { network, server } from './stellar';

const PRICE = 25n * 10_000_000n; // 25 XLM

/** Pays for a coffee and returns the transaction hash once the payment is final. */
export async function payForCoffee(customer: Keypair, shop: string): Promise<string> {
  const xlm = new Contract(Asset.native().contractId(network));
  const account = await server.getAccount(customer.publicKey());
  const draft = new TransactionBuilder(account, { fee: '1000000', networkPassphrase: network })
    .addOperation(xlm.call('transfer',
      new Address(customer.publicKey()).toScVal(),
      new Address(shop).toScVal(),
      nativeToScVal(PRICE, { type: 'i128' })))
    .setTimeout(60)
    .build();

  const tx = await server.prepareTransaction(draft);
  tx.sign(customer);
  const { hash } = await server.sendTransaction(tx);

  let result = await server.getTransaction(hash);
  while (result.status === 'NOT_FOUND') {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    result = await server.getTransaction(hash);
  }
  if (result.status === 'FAILED') {
    throw new Error(`payment refused: ${result.resultXdr.result().switch().name}`);
  }
  return hash;
}
