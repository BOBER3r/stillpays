// A worker for the live test. The page starts three, like the three processes of the command:
// one makes the new kinds of transactions, one tests the app's SDK version, one tests the current version.
import { type CanaryRun, runCanary } from '../../src/canary';
import { fund } from '../../src/network';
import { type Check, probe } from '../../src/probe';

export type ProofReply = { canary: CanaryRun } | { paid: string } | { checks: Check[] } | { problem: string };
const say = (reply: ProofReply) => postMessage(reply);

let made: (canary: CanaryRun) => void;
const canary = new Promise<CanaryRun>((resolve) => { made = resolve; });

addEventListener('message', async ({ data }: MessageEvent<{ version?: string; canary?: CanaryRun }>) => {
  if (data.canary) return made(data.canary);
  try {
    const wasm = new Uint8Array(await (await fetch('canary.wasm')).arrayBuffer());
    if (!data.version) return say({ canary: await runCanary(wasm) });
    const build = `./sdk/${data.version}.js`; // the SDK's own build for browsers, as npm has it
    const [types] = await Promise.all([fetch(`sdk/${data.version}.json`).then((r) => r.json()), import(build)]);
    const S = (globalThis as unknown as { StellarSdk: any }).StellarSdk;
    const [payer, classicPayer, shop] = [S.Keypair.random(), S.Keypair.random(), S.Keypair.random()];
    await Promise.all([payer, classicPayer, shop].map((key) => fund(key.publicKey())));
    const events = Object.keys(types).find((path) => /\/@stellar\/stellar-sdk\/.*\/(rpc|soroban)\/api\.d\.ts$/.test(path))!;
    say({ checks: await probe({
      S, wasm, accounts: { payer: payer.secret(), classicPayer: classicPayer.secret(), shop: shop.publicKey() },
      typesMention: (field) => new RegExp(`\\b${field}\\??:`).test(types[events]),
    }, canary, (paid) => say({ paid })) });
  } catch (error) {
    say({ problem: (error as Error).message });
  }
});
