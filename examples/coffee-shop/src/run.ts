// Buys one coffee on testnet with new accounts, then asks the network itself what happened.
import { Keypair } from '@stellar/stellar-sdk';
import { payForCoffee } from './pay';

async function main() {
  const customer = Keypair.random();
  const shop = Keypair.random();
  await Promise.all([customer, shop].map(async (key) => {
    const response = await fetch(`https://friendbot.stellar.org/?addr=${key.publicKey()}`);
    if (!response.ok) throw new Error('the testnet faucet did not answer, try again');
  }));

  console.log('Buying a coffee for 25 XLM...');
  try {
    console.log(`The app says:     Paid. Enjoy your coffee! (${await payForCoffee(customer, shop.publicKey())})`);
  } catch (error) {
    console.log(`The app says:     Payment failed, please try again. (${(error as Error).message})`);
    process.exitCode = 1;
  }

  const account = await (await fetch(`https://horizon-testnet.stellar.org/accounts/${shop.publicKey()}`)).json();
  console.log(`The network says: the shop received ${account.balances[0].balance - 10_000} XLM.`);
  console.log(`                  https://stellar.expert/explorer/testnet/account/${shop.publicKey()}`);
}

main();
