// The sample app's payment code, unchanged. build.mjs decides which SDK version it gets.
import { Keypair } from '@stellar/stellar-sdk';
import { payForCoffee } from '../../examples/coffee-shop/src/pay';

export function newAccount() {
  const key = Keypair.random();
  return { address: key.publicKey(), secret: key.secret() };
}

export const buy = (secret: string, shop: string) => payForCoffee(Keypair.fromSecret(secret), shop);
