// The page: the terminal shows what the app says, the receipt shows what the network says.
import './check';

/** What shop.ts exports. It is built once per SDK version and loaded with a click. */
interface Shop { newAccount(): { address: string; secret: string }; buy(secret: string, shop: string): Promise<void> }

const HORIZON = 'https://horizon-testnet.stellar.org';
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const [screen, pay, note, lines, total, shopLink] = [el('screen'), el<HTMLButtonElement>('pay'), el('note'), el('lines'), el('total'), el('shop-link')];

let accounts: { customer: string; shop: string } | undefined;
const seen = new Set<string>();

function make(tag: string, text: string, className = ''): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
const show = (big: string, ...rest: string[]) => screen.replaceChildren(make('p', big, 'big'), ...rest.map((text) => make('p', text)));
const link = (text: string, href: string) => Object.assign(make('a', text) as HTMLAnchorElement, { href, target: '_blank', rel: 'noopener' });

async function openAccounts(sdk: Shop) {
  const [customer, shop] = [sdk.newAccount(), sdk.newAccount()];
  await Promise.all([customer, shop].map(async ({ address }) => {
    const response = await fetch(`https://friendbot.stellar.org/?addr=${address}`).catch(() => undefined);
    if (!response?.ok) throw new Error('faucet');
  }));
  shopLink.replaceChildren(link(`${shop.address.slice(0, 6)}...${shop.address.slice(-6)}`, `${EXPLORER}/account/${shop.address}`));
  return { customer: customer.secret, shop: shop.address };
}

/** Prints every payment that reached the shop, and tells if there was a new one. Asks Horizon directly, without an SDK. */
async function printReceipt(shop: string): Promise<boolean> {
  const known = seen.size;
  for (let attempt = 0; attempt < 10 && seen.size === known; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000));
    const page = await (await fetch(`${HORIZON}/accounts/${shop}/payments?order=asc&limit=50`)).json();
    for (const { transaction_hash: hash, created_at: at, asset_balance_changes: changes } of page._embedded.records) {
      const change = changes?.find((entry: { to: string }) => entry.to === shop);
      if (!change || seen.has(hash)) continue;
      seen.add(hash);
      const item = document.createElement('li');
      item.append(make('span', new Date(at).toLocaleTimeString()), make('span', `${Number(change.amount)} XLM`));
      const detail = make('small', 'Transaction ');
      detail.append(link(`${hash.slice(0, 10)}...`, `${EXPLORER}/tx/${hash}`));
      item.append(detail);
      lines.append(item);
    }
  }
  total.textContent = `${seen.size * 25} XLM`;
  return seen.size > known;
}

pay.addEventListener('click', async () => {
  const name = document.querySelector<HTMLInputElement>('input[name=sdk]:checked')!.value;
  pay.disabled = true;
  note.textContent = '';
  try {
    show('One moment', accounts ? 'Loading the app' : 'Opening a customer and a shop account on testnet');
    const bundle = `./${name}.js`; // a variable, so that the build leaves it to the browser
    const sdk: Shop = await import(bundle);
    accounts ??= await openAccounts(sdk);
    show('Paying', '25 XLM', 'Waiting for the network, about 5 seconds');
    const error = await sdk.buy(accounts.customer, accounts.shop).then(() => undefined, (problem: Error) => problem);
    if (error) show('Payment failed', 'Please try again.', `(${error.message})`);
    else show('Paid', 'Enjoy your coffee!');
    const arrived = await printReceipt(accounts.shop);
    pay.textContent = error ? 'Try again' : 'Pay 25 XLM';
    if (!error) note.textContent = 'Same code, same shop. Only the SDK version changed.';
    else if (!arrived) note.textContent = 'This time no payment reached the shop, so the error is right. Try again.';
    else if (seen.size > 1) note.textContent = `The customer has now paid ${seen.size} times.`;
    else note.textContent = 'The terminal shows an error, but look at the receipt. Would you press “Try again”?';
  } catch {
    show('Not connected', 'Testnet or its faucet did not answer.', 'Wait a moment, then try again.');
  }
  pay.disabled = false;
});

const verdicts: [string, number, string][] = [['Broken', 11, '#b3261e'], ['At risk', 21, '#e08a00'], ['Check by hand', 12, '#8a9aa1'], ['Could not test', 1, '#c9d3d7'], ['Works', 12, '#0b7a4b']];
el('survey').append(...verdicts.map(([name, n, color]) => {
  const [row, boxes] = [document.createElement('div'), document.createElement('span')];
  boxes.style.setProperty('--c', color);
  boxes.append(...Array.from({ length: n }, () => document.createElement('i')));
  row.append(make('span', `${name}: ${n}`), boxes);
  return row;
}));
