// Measures the numbers in the README and writes them to results.json. About 3 minutes.
//   npm run build && node metrics/measure.mjs
// It makes real payments on testnet with throwaway accounts. Mainnet is only read, without a key.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { installSdk, testLive } from '../dist/src/live.js';

const NAME = '@stellar/stellar-sdk';
const MAINNET = 'https://mainnet.sorobanrpc.com';
const XLM = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const json = async (url, body) => {
  const response = await fetch(url, { ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
};

/** Weekly downloads per version, from npm. */
async function downloads() {
  const [week, { downloads: versions }] = await Promise.all([
    json(`https://api.npmjs.org/downloads/point/last-week/${NAME}`),
    json(`https://api.npmjs.org/versions/${encodeURIComponent(NAME)}/last-week`),
  ]);
  return { start: week.start, end: week.end, total: Object.values(versions).reduce((sum, n) => sum + n, 0), versions };
}

/** Runs the tool's own checks on each version, nine at a time so that the testnet faucet keeps up. */
async function onTestnet(versions) {
  const found = {};
  for (let i = 0; i < versions.length; i += 9) {
    const batch = versions.slice(i, i + 9);
    for (const [j, result] of (await testLive(batch.map((version) => installSdk(NAME, version)))).entries()) {
      if (result instanceof Error) throw result;
      const untested = result.checks.filter((check) => check.verdict === 'untested');
      if (untested.length) throw new Error(`${batch[j]}: ${untested.map((check) => check.id)} did not finish. Run this again.`);
      // A check that is missing here means that this version does not have the function yet.
      found[batch[j]] = Object.fromEntries(result.checks.map((check) => [check.id, check.verdict]));
    }
    console.error(`testnet: ${Object.keys(found).length} of ${versions.length} versions`);
  }
  return found;
}

/** Lets each version read the same recent mainnet data. A local server keeps the answers, so the public one is asked once, and slowly. */
async function onMainnet(versions) {
  const answers = new Map();
  let queue = Promise.resolve();
  const fetchSlowly = async (body) => {
    for (let attempt = 0; ; attempt++) {
      await sleep(attempt ? 10_000 : 300);
      const answer = await json(MAINNET, body).catch((error) => error);
      if (!(answer instanceof Error)) return answer;
      if (attempt === 3) throw answer;
    }
  };
  const ask = (method, params) => {
    const key = JSON.stringify([method, params]);
    if (!answers.has(key)) {
      const answer = queue.then(() => fetchSlowly({ jsonrpc: '2.0', id: 1, method, params }));
      queue = answer.catch(() => {});
      answers.set(key, answer);
    }
    return answers.get(key);
  };
  const server = createServer(async (request, response) => {
    const { id, method, params } = JSON.parse(Buffer.concat(await request.toArray()).toString());
    const answer = await ask(method, params).then((found) => ({ ...found, id }), (error) => ({ jsonrpc: '2.0', id, error: { code: -1, message: `NETWORK ${error.message}` } }));
    response.setHeader('content-type', 'application/json').end(JSON.stringify(answer));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  const latest = (await ask('getLatestLedger')).result;
  const recent = (await ask('getTransactions', { startLedger: latest.sequence - 5, pagination: { limit: 200 } })).result.transactions;
  const hashes = recent.filter((transaction) => transaction.status === 'SUCCESS').slice(0, 50).map((transaction) => transaction.txHash);
  const pages = Array.from({ length: 10 }, (_, i) => latest.sequence - 20 * (i + 1));

  const read = {};
  for (const version of versions) {
    const { dir } = await installSdk(NAME, version);
    const S = createRequire(join(dir, 'package.json'))(NAME);
    const rpc = new (S.rpc ?? S.SorobanRpc).Server(`http://127.0.0.1:${server.address().port}`, { allowHttp: true });
    const count = async (list, run) => {
      let ok = 0;
      for (let i = 0; i < list.length; i += 5) {
        for (const { status, reason } of await Promise.allSettled(list.slice(i, i + 5).map(run))) {
          if (status === 'fulfilled') ok++;
          else if (/NETWORK/.test(reason?.message)) throw new Error(`mainnet did not answer: ${reason.message}`);
        }
      }
      return ok;
    };
    read[version] = {
      transactions: await count(hashes, (hash) => rpc.getTransaction(hash)),
      eventPages: await count(pages, (startLedger) => rpc.getEvents({ startLedger, filters: [{ type: 'contract', contractIds: [XLM] }], limit: 200 })),
      latestLedger: await count([0], () => rpc.getLatestLedger()) === 1,
      // Missing if this version does not have the function yet.
      ...(rpc.getTransactions && { transactionPages: await count(pages, (startLedger) => rpc.getTransactions({ startLedger, pagination: { limit: 100 } })) }),
      ...(rpc.getLedgers && { ledgerPages: await count(pages, (startLedger) => rpc.getLedgers({ startLedger, pagination: { limit: 1 } })) }),
    };
    console.error(`mainnet: ${version} ${JSON.stringify(read[version])}`);
  }
  server.close();
  return { ledger: latest.sequence, transactions: hashes.length, pages: pages.length, read };
}

const npm = await downloads();
// Every version with at least 0.1% of the downloads. Release candidates are left out.
const versions = Object.keys(npm.versions).filter((version) => /^\d+\.\d+\.\d+$/.test(version) && npm.versions[version] >= npm.total / 1000)
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const mainnet = await onMainnet(versions);
const testnet = await onTestnet(versions);
writeFileSync(new URL('results.json', import.meta.url), JSON.stringify({ date: new Date().toISOString().slice(0, 10), npm: { ...npm, versions: undefined }, versions: versions.map((version) => ({ version, downloads: npm.versions[version], testnet: testnet[version], mainnet: mainnet.read[version] })), mainnet: { ...mainnet, read: undefined } }, null, 1));
