// A worker that checks one GitHub repository with the tool's own code and the recorded results.
import { maxSatisfying } from 'semver';
import ts from 'typescript';
import { detect, type Target, walk } from '../../src/detect';
import { judge, type Report, worst } from '../../src/judge';
import type { LiveResult, Sdk } from '../../src/live';
import { addressNote, effectOf, forAgent, render } from '../../src/report';
import { recall, type Recorded } from '../../src/results';
import { put, readFileSync, system } from './node';
import { BY_COMMAND } from './words';

/** A report with the texts that the page shows. */
export interface Card {
  index: number;
  report: Report;
  headline: string;
  note?: string;
  /** What to paste into the chat of an AI coding agent. */
  task?: string;
  /** What the user of the app notices, by the function that fails. */
  effects: Record<string, string>;
  /** The source of every file with a finding. */
  sources: Record<string, string>;
}
export type Request = { repo: string } | { sample: true } | { live: LiveResult; index: number };
export type Reply = { step: string } | { cards: Card[] } | { card: Card } | { problem: string };

const NAME = '@stellar/stellar-sdk';
const [SMALLEST, CURRENT] = ['16.4.1', '17.5.0'];
const MANIFEST = /(^|\/)(package\.json|tsconfig[^/]*\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?)$/;
const SOURCE = /\.([cm]?[jt]sx?|vue|svelte|astro)$/;
/** More would take minutes and use up what GitHub allows. */
const MAX_FILES = 3000;

(ts as unknown as { setSys(sys: object): void }).setSys(system);
const say = (reply: Reply) => postMessage(reply);
const json = async (url: string) => (await fetch(url)).json();

const loaded = new Map<string, Promise<void>>();
/** Puts prepared files on the disk, once. */
function load(name: string, into: string, rename = (path: string) => path): Promise<void> {
  if (!loaded.has(into)) loaded.set(into, json(name).then((found: Record<string, string>) => {
    for (const [path, text] of Object.entries(found)) put(`${into}/${rename(path)}`, text.length, text);
  }));
  return loaded.get(into)!;
}

/** The types of one SDK version, under the name that the app uses for it. */
async function sdkFor(version: string, name = NAME, base?: string): Promise<Sdk> {
  const dir = `/sdk/${name}/${version}`;
  await load(`sdk/${version}.json`, dir, (path) => path.replace(`node_modules/${NAME}/`, `node_modules/${name}/`));
  return { name, version, dir, ...(base && { base }) };
}

async function download(repo: string, root: string): Promise<void> {
  say({ step: 'Reading the list of files on GitHub' });
  const response = await fetch(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
  if (response.status === 404) throw new Error('GitHub has no public repository at this address.');
  if (response.status === 403 || response.status === 429) throw new Error('GitHub lets one internet address check 60 repositories per hour, and yours are used up. Try again later. ' + BY_COMMAND);
  if (!response.ok) throw new Error(`GitHub did not answer (${response.status}). Try again.`);
  const { tree, truncated }: { tree: { path: string; type: string; size: number }[]; truncated: boolean } = await response.json();
  for (const { path, type, size } of tree) if (type === 'blob') put(`${root}/${path}`, size);

  const fetchAll = async (wanted: string[]) => {
    const queue = [...wanted];
    await Promise.all(Array.from({ length: 24 }, async () => {
      for (let file = queue.pop(); file; file = queue.pop()) {
        const url = `https://raw.githubusercontent.com/${repo}/HEAD/${file.slice(root.length + 1).split('/').map(encodeURIComponent).join('/')}`;
        const got = await fetch(url).then((r) => r.ok ? r : fetch(url), () => fetch(url));
        if (!got.ok) throw new Error(`GitHub did not send ${file.slice(root.length + 1)} (${got.status}). Try again.`);
        const text = await got.text();
        put(file, text.length, text);
      }
    }));
  };
  const all = [...walk(root)];
  await fetchAll(all.filter((file) => MANIFEST.test(file)));
  if (!detect(root).length) return;
  const sources = tree.filter(({ path, size }) => SOURCE.test(path) && size < 1_000_000).map(({ path }) => `${root}/${path}`).filter((file) => all.includes(file));
  if (truncated || sources.length > MAX_FILES) throw new Error('This repository is too big for a browser. ' + BY_COMMAND);
  say({ step: `Downloading ${sources.length} source files` });
  await fetchAll(sources);
}

function toCard(root: string, report: Report, index: number): Card {
  const { live, findings } = report;
  return {
    index, report, note: addressNote(report), task: forAgent(report),
    headline: render(report, false).split('\n')[0]!.replace(/^[A-Z ]+ {2}/, ''),
    effects: Object.fromEntries(findings.map(({ api }) => [api, effectOf(worst(live!.checks, api)!, live!.checks)])),
    sources: Object.fromEntries(findings.map(({ file }) => [file, readFileSync(`${root}/${file}`)])),
  };
}

let checkAgain: (live: LiveResult, index: number) => Card;

async function check(root: string): Promise<Card[]> {
  const targets = detect(root);
  if (!targets.length) throw new Error(`No package.json here asks for ${NAME}.`);
  const [recorded] = await Promise.all([json('results.json') as Promise<Recorded>, load('compiler.json', '/compiler')]);
  const versions = recorded.versions.map(({ version }) => version);
  const [current, small] = [{ name: NAME, version: CURRENT, dir: `/sdk/${NAME}/${CURRENT}` }, await sdkFor(SMALLEST)];
  const smallest = recall(recorded, small, current);
  const dirs = targets.map((target) => target.dir);

  const test = async (target: Target): Promise<LiveResult | Error> => {
    if (target.conflict) return new Error(`${target.conflict}. Delete the one you do not use, or name your tool in "packageManager".`);
    // Without a lockfile this is a range, and npm installs the newest version in it.
    const version = maxSatisfying(versions, target.version) ?? target.version;
    try {
      const live = recall(recorded, { name: target.name, version, dir: '', base: target.baseVersion }, current);
      if (parseInt(version) > parseInt(SMALLEST)) await sdkFor(CURRENT);
      return { ...live, sdk: await sdkFor(version, target.name, target.baseVersion) };
    } catch (error) {
      return error as Error;
    }
  };
  const cards: Card[] = [];
  for (const [index, target] of targets.entries()) {
    const live = await test(target);
    if (!(live instanceof Error)) say({ step: `Reading the code with the types of SDK ${live.sdk.version}` });
    cards.push(toCard(root, judge(root, target, live, smallest, dirs), index));
  }
  checkAgain = (live, index) => toCard(root, judge(root, targets[index]!, live, smallest, dirs), index);
  return cards;
}

addEventListener('message', async ({ data }: MessageEvent<Request>) => {
  try {
    if ('live' in data) return say({ card: checkAgain(data.live, data.index) });
    const root = 'repo' in data ? `/app/${data.repo.split('/')[1]}` : '/app/coffee-shop';
    if ('repo' in data) await download(data.repo, root);
    else await load('sample.json', root);
    say({ cards: await check(root) });
  } catch (error) {
    say({ problem: (error as Error).message });
  }
});
