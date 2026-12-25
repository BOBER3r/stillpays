// Measures how often a list of token transfers fails on mainnet and writes it to events.json. About 2 minutes.
//   npm run build && node metrics/events.mjs
// It takes the ten busiest tokens at ten moments of the last day. Each SDK version then reads the same lists.
// Mainnet is only read, without a key.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { installSdk } from '../dist/src/live.js';

const NAME = '@stellar/stellar-sdk';
const MAINNET = 'https://mainnet.sorobanrpc.com';
const DAY = 17_280; // ledgers
const transfer = nativeToScVal('transfer', { type: 'symbol' }).toXDR('base64');
/** Without this filter, a list of XLM events holds little else than transaction fees. Tokens name the asset in a fourth topic, or have three. */
const filter = (contractIds) => ({ type: 'contract', contractIds, topics: [[transfer, '*', '*', '*'], [transfer, '*', '*']] });

/** With a pause, because the server is public. */
async function ask(method, params) {
  for (let attempt = 0; ; attempt++) {
    await sleep(attempt ? 10_000 : 250);
    try {
      const response = await fetch(MAINNET, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
      const { result, error } = await response.json();
      if (!result) throw new Error(`${method}: ${JSON.stringify(error)}`);
      return result;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

const { latestLedger } = await ask('getHealth');
const moments = Array.from({ length: 10 }, (_, i) => latestLedger - 100 - i * DAY / 10);
const seen = new Map();
for (const startLedger of moments) {
  const { events } = await ask('getEvents', { startLedger, filters: [filter([])], pagination: { limit: 1000 } });
  for (const { contractId } of events) seen.set(contractId, (seen.get(contractId) ?? 0) + 1);
}
const tokens = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([contract]) => contract);
const lists = new Map();
const wanted = tokens.flatMap((contract) => moments.map((startLedger) => ({ contract, startLedger })));
// Three requests at a time.
await Promise.all([0, 1, 2].map(async () => {
  for (let next = wanted.pop(); next; next = wanted.pop()) {
    // 100 is what an app gets if it does not ask for a number.
    const list = await ask('getEvents', { startLedger: next.startLedger, filters: [filter([next.contract])], pagination: { limit: 100 } });
    if (list.events.length) lists.set(`${next.contract} ${next.startLedger}`, list);
  }
}));

const server = createServer(async (request, response) => {
  const { id, params } = JSON.parse(Buffer.concat(await request.toArray()).toString());
  response.setHeader('content-type', 'application/json').setHeader('connection', 'close').end(JSON.stringify({ jsonrpc: '2.0', id, result: lists.get(`${params.filters[0].contractIds[0]} ${params.startLedger}`) }));
}).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));

const failed = {};
for (const { version } of JSON.parse(readFileSync(new URL('results.json', import.meta.url), 'utf8')).versions) {
  const { dir } = await installSdk(NAME, version);
  const S = createRequire(join(dir, 'package.json'))(NAME);
  const rpc = new (S.rpc ?? S.SorobanRpc).Server(`http://127.0.0.1:${server.address().port}`, { allowHttp: true });
  failed[version] = Object.fromEntries(tokens.map((contract) => [contract, 0]));
  await Promise.all([...lists.keys()].map(async (key) => {
    const [contract, startLedger] = key.split(' ');
    await rpc.getEvents({ startLedger: Number(startLedger), filters: [filter([contract])], limit: 100 }).catch((error) => {
      if (!/ScAddressType/.test(error.message)) throw error;
      failed[version][contract]++;
    });
  }));
  console.error(`${version}: ${Object.values(failed[version]).reduce((sum, n) => sum + n, 0)} of ${lists.size} lists failed`);
}
server.close();
writeFileSync(new URL('events.json', import.meta.url), JSON.stringify({
  date: new Date().toISOString().slice(0, 10), ledgers: [moments.at(-1), moments[0]], lists: lists.size,
  perToken: Object.fromEntries(tokens.map((contract) => [contract, [...lists.keys()].filter((key) => key.startsWith(contract)).length])), failed,
}, null, 1));
