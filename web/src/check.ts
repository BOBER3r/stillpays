// "Check your own app": sends a GitHub address to the scanning worker, shows the lines that fail, and runs the live test.
import type { CanaryRun } from '../../src/canary';
import type { LiveCheck, LiveResult } from '../../src/live';
import type { Check } from '../../src/probe';
import { compare } from '../../src/results';
import type { ProofReply } from './prove';
import { BY_COMMAND } from './words';
import type { Card, Reply, Request } from './scan';

const EXPLORER = 'https://stellar.expert/explorer/testnet';
const SAMPLE = 'https://github.com/BOBER3r/stillworks/blob/main/examples/coffee-shop';
/** Most serious first. */
const STATES = { broken: 'Broken', risk: 'At risk', unclear: 'Check by hand', untested: 'Could not test', works: 'Works' };
/** Lines of code around each finding, and how many pieces of code or lines of a list to show. */
const [AROUND, SHOWN] = [2, 6];
/** What the live test reads, in the words of the proof. */
const READS = {
  'own-result': 'Its own payment of 25 XLM', 'read-muxed': 'A payment to a W... address',
  'read-delegated': 'A payment approved by a delegate', 'read-shared': 'A new contract that shares code',
};

const form = document.getElementById('check-form') as HTMLFormElement;
const field = form.elements.namedItem('repo') as HTMLInputElement;
const [status, answers] = [document.getElementById('check-status')!, document.getElementById('answers')!];

type Child = Node | string | false | undefined;
function el(tag: string, className = '', ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== false && child !== undefined));
  return node;
}
const link = (href: string, text: string) => Object.assign(el('a', '', text) as HTMLAnchorElement, { href, target: '_blank', rel: 'noopener' });
const more = (n: number, what: string) => n > SHOWN && el('p', 'quiet', `And ${n - SHOWN} more ${what}. The command lists all of them.`);

/** A button that copies a text, and the text itself. A task shows up only once it is copied. */
function copier(label: string, text: string, hint: string, shown = false): HTMLElement {
  const button = el('button', 'copy', label);
  const said = Object.assign(el('p', 'quiet', hint), { role: 'status' });
  const copy = Object.assign(el('pre', '', text), { hidden: !shown });
  button.addEventListener('click', async () => {
    const copied = await navigator.clipboard.writeText(text).then(() => true, () => false);
    said.textContent = copied ? 'Copied. This is the text:' : 'Your browser did not allow it. Select the text here and copy it:';
    copy.hidden = false;
  });
  return el('div', 'copier', button, said, copy);
}
const command = () => copier('Copy the command', `git clone https://github.com/BOBER3r/stillworks && cd stillworks && npm ci && npm run check -- ${home.replace('/blob/HEAD', '')}`,
  'Run this in a terminal on your computer. It needs Git and Node 22.12 or newer, and makes a real test payment.', true);

let scanner: Worker | undefined;
/** Where the checked code is on GitHub. */
let home = '';

function start(request: Request, from: string): void {
  scanner?.terminate();
  scanner = new Worker('scan.js', { type: 'module' });
  home = from;
  answers.replaceChildren();
  status.className = 'busy';
  scanner.onmessage = ({ data }: MessageEvent<Reply>) => {
    if ('step' in data) { status.textContent = data.step; return; }
    if ('card' in data) { document.getElementById(`answer-${data.card.index}`)!.replaceWith(draw(data.card)); return; }
    status.className = '';
    if ('problem' in data) {
      status.textContent = data.problem;
      if (data.problem.endsWith(BY_COMMAND)) answers.replaceChildren(command());
      return;
    }
    const order = Object.keys(STATES);
    status.textContent = data.cards.length === 1 ? '' : `${data.cards.length} folders use the SDK.`;
    answers.replaceChildren(...data.cards.sort((a, b) => order.indexOf(a.report.state) - order.indexOf(b.report.state)).map(draw));
  };
  scanner.onerror = () => { status.className = ''; status.textContent = `This browser could not run the check. ${BY_COMMAND}`; answers.replaceChildren(command()); };
  status.textContent = 'Starting';
  scanner.postMessage(request);
}

/** The code around the findings in one file, with the function that fails marked in its line. */
function code(file: string, source: string, found: Card['report']['findings']): HTMLElement[] {
  const lines = source.split('\n');
  const flagged = new Map(found.map((finding) => [finding.line, finding]));
  const pieces: number[][] = [];
  for (const line of [...flagged.keys()].sort((a, b) => a - b)) {
    const from = Math.max(1, line - AROUND);
    const last = pieces.at(-1);
    if (last && from <= last[1]! + 1) last[1] = Math.min(lines.length, line + AROUND);
    else pieces.push([from, Math.min(lines.length, line + AROUND)]);
  }
  return pieces.map(([from, to]) => {
    const shown = lines.slice(from! - 1, to);
    const indent = Math.min(...shown.filter((text) => text.trim()).map((text) => text.search(/\S/)));
    const first = [...flagged.keys()].find((line) => line >= from! && line <= to!)!;
    return el('figure', '', el('figcaption', '', link(`${home}/${file}#L${first}`, `${file}:${first}`)), el('ol', '', ...shown.map((raw, i) => {
      const [text, finding] = [raw.slice(indent), flagged.get(from! + i)];
      const name = finding?.api.split('.')[1] ?? '';
      const at = finding ? text.indexOf(name) : -1;
      const row = el('li', finding ? 'fails' : '', el('span', 'number', String(from! + i)),
        el('code', '', ...(at < 0 ? [text] : [text.slice(0, at), el('mark', '', name), text.slice(at + name.length)])));
      if (finding && !finding.sure) row.append(el('span', 'quiet', 'type unknown, check by hand'));
      return row;
    })));
  });
}

function fix({ report: { upgrade, better }, note }: Card): HTMLElement | false {
  if (!upgrade) return note ? el('p', '', note) : false;
  const { version, edits, left } = upgrade;
  return el('div', 'fix', el('h4', '', `Fix: upgrade to ${version}`), el('p', '', `${better ? 'It can read everything on the network today.' : 'It passed every check.'} ${note ?? ''}`),
    ...edits.slice(0, SHOWN).map(({ file, line, from, to }) => el('div', 'diff', link(`${home}/${file}#L${line}`, `${file}:${line}`), el('del', '', from), el('ins', '', to))),
    more(edits.length, 'changes'),
    left.length > 0 && el('p', '', 'Left for you:'),
    left.length > 0 && el('ul', '', ...left.slice(0, SHOWN).map(({ file, line, message }) => el('li', '', link(`${home}/${file}#L${line}`, `${file}:${line}`), ` ${message}`))),
    more(left.length, 'lines for you'));
}

function proof(live: LiveResult): HTMLElement {
  const hashes: Record<string, string | undefined> = { 'own-result': live.paid, ...Object.fromEntries(live.canary!.shapes.map(({ id, hash }) => [`read-${id}`, hash])) };
  const app = (check?: LiveCheck) => !check || check.verdict === 'untested' ? el('td', 'quiet', 'Not tried') : check.verdict === 'works' ? el('td', 'good', 'Reads it') : el('td', 'bad', `Error: ${check.error}`);
  return el('table', '', el('thead', '', el('tr', '', el('th', '', 'Sent a moment ago'), el('th', '', `The app, with SDK ${live.sdk.version}`), el('th', '', 'The network'))),
    el('tbody', '', ...Object.entries(READS).map(([id, text]) => el('tr', '', el('th', '', text), app(live.checks.find((check) => check.id === id)),
      el('td', '', hashes[id] ? link(`${EXPLORER}/tx/${hashes[id]}`, 'It went through') : 'Not sent')))));
}

function draw(card: Card): HTMLElement {
  const { index, report: { state, target, problem, live, findings, unreadable, alsoUsed }, headline, effects, sources, task } = card;
  const groups = Map.groupBy(findings, ({ api }) => effects[api]!);
  const day = live?.recorded && new Date(live.recorded).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const failed = live?.checks.filter(({ verdict }) => verdict !== 'works').length;
  const node = el('article', state, el('header', '', el('h3', '', headline), el('p', 'stamp', STATES[state])),
    problem && el('p', '', problem[0]!.toUpperCase() + problem.slice(1)),
    problem?.endsWith('a live test.') && command(),
    ...[...groups].flatMap(([effect, group]) => {
      const pieces = [...Map.groupBy(group, ({ file }) => file)].flatMap(([file, found]) => code(file, sources[file]!, found));
      return [el('p', 'effect', effect), ...pieces.slice(0, SHOWN), more(pieces.length, 'places')];
    }),
    unreadable.length > 0 && state !== 'works' && el('p', '', `May use the SDK too, but Stillworks cannot read this kind of file: ${unreadable.join(', ')}`),
    alsoUsed.length > 0 && el('p', 'quiet', `Also used, and not covered by any check: ${alsoUsed.join(', ')}`),
    fix(card),
    task && copier('Copy for your AI agent', task, 'The lines, the reason and the change to make, as a task that you can paste into its chat.'));
  node.id = `answer-${index}`;
  if (!live) return node;

  if (live.canary) node.append(el('h4', '', 'Proof from the test network'), proof(live));
  else node.append(prover(card));
  node.append(el('details', '', el('summary', '', `${failed} of ${live.checks.length} checks fail on SDK ${live.sdk.version}`),
    el('p', 'quiet', `The version comes from ${target.lockfile ?? `package.json, which asks for ${target.range}`}. ${day ? `The results were recorded on ${day}` : 'Tested just now'}, compared with SDK ${live.current.version}.`),
    el('ul', 'checks', ...live.checks.map(({ what, verdict, error }) => el('li', verdict, what, error && el('span', 'quiet', ` ${error}`))))));
  return node;
}

function prover({ index, report }: Card): HTMLElement {
  const button = el('button', 'go', 'Prove it with a real payment') as HTMLButtonElement;
  const log = el('p', 'quiet', `Your browser pays on Stellar's test network with SDK ${report.live!.sdk.version}. It takes about 30 seconds, costs nothing and needs no wallet.`);
  button.addEventListener('click', async () => {
    button.disabled = true;
    log.className = 'busy';
    log.textContent = 'Opening test accounts';
    try {
      const live = await testNow(report.live!, (text) => { log.textContent = text; });
      scanner!.postMessage({ live, index } satisfies Request);
    } catch (error) {
      log.className = '';
      log.textContent = `The test did not finish: ${(error as Error).message}. The answer above stays. Try again in a moment.`;
      button.disabled = false;
    }
  });
  return el('div', 'prove', button, log);
}

/** The same test as in the command, with three workers in place of its three processes. */
async function testNow({ sdk, current }: LiveResult, say: (text: string) => void): Promise<LiveResult> {
  const workers = [undefined, sdk.version, current.version].map((version) => {
    const worker = new Worker('prove.js', { type: 'module' });
    worker.postMessage({ version });
    return worker;
  });
  const [maker, own, reference] = workers as [Worker, Worker, Worker];
  let paid: string | undefined;
  own.addEventListener('message', ({ data }: MessageEvent<ProofReply>) => {
    if ('paid' in data) { paid = data.paid; say(`Paid 25 XLM with SDK ${sdk.version}. Now reading the result, and three new kinds of transactions`); }
  });
  const reply = <Key extends string, Value>(worker: Worker, key: Key) => new Promise<Value>((resolve, reject) => {
    worker.addEventListener('message', ({ data }) => { if (key in data) resolve(data[key]); else if ('problem' in data) reject(new Error(data.problem)); });
    worker.addEventListener('error', () => reject(new Error('this browser could not load the SDK')));
  });
  try {
    const [canary, tried, passed] = await Promise.all([
      reply<'canary', CanaryRun>(maker, 'canary').then((canary) => { for (const worker of [own, reference]) worker.postMessage({ canary }); return canary; }),
      reply<'checks', Check[]>(own, 'checks'), reply<'checks', Check[]>(reference, 'checks'),
    ]);
    if (!passed.find(({ id }) => id === 'payment')?.ok) throw new Error('the current SDK could not pay either, so testnet is not ready');
    return { sdk, current, paid, canary, checks: compare(tried, passed) };
  } finally {
    for (const worker of workers) worker.terminate();
  }
}

const REPO = /^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/.*)?$/;
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const repo = REPO.exec(field.value.trim())?.[1];
  if (!repo) { status.textContent = 'Write it like github.com/owner/repo.'; return; }
  history.replaceState(null, '', `#${repo}`); // a link to this answer
  start({ repo }, `https://github.com/${repo}/blob/HEAD`);
});
document.getElementById('check-sample')!.addEventListener('click', () => start({ sample: true }, SAMPLE));
if (REPO.test(location.hash.slice(1))) {
  field.value = `github.com/${location.hash.slice(1)}`;
  form.requestSubmit();
}
