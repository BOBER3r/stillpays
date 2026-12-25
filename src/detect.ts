// Finds which SDK version a project really installs, from its lockfile.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parse } from 'yaml';

export const SDK_NAMES = ['@stellar/stellar-sdk', 'stellar-sdk'];
const BASE = '@stellar/stellar-base';
/** Folders that tools write to. Inside `src` the same names hold the app's own code. */
const OUTPUT = new Set(['dist', 'build', 'out', 'target', 'coverage', 'vendor']);
const LOCKFILES = [
  ['npm', 'package-lock.json', npm], ['pnpm', 'pnpm-lock.yaml', pnpm], ['yarn', 'yarn.lock', yarn],
  ['bun', 'bun.lock', bun], ['bun', 'bun.lockb', () => () => undefined], // the old binary format cannot be read
] as const;

export interface Target {
  /** Folder of the package.json that asks for the SDK. */
  dir: string;
  /** The name the app imports. */
  name: string;
  /** The npm package behind that name. It differs for an `npm:` alias. */
  source: string;
  /** What package.json asks for. */
  range: string;
  /** The locked version, or the range when there is no usable lockfile. */
  version: string;
  baseVersion?: string;
  lockfile?: string;
  /** A lockfile that is there, but does not tell the version. */
  unread?: string;
  /** Two lockfiles that name different versions, and nothing says which one is in use. */
  conflict?: string;
  /** Folders of packages that use the SDK only through this one. */
  usedBy?: string[];
}

export function* walk(dir: string, inSource = false): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.') || (!inSource && OUTPUT.has(entry.name))) continue;
      yield* walk(join(dir, entry.name), inSource || entry.name === 'src');
    } else if (entry.isFile()) yield join(dir, entry.name);
  }
}

export function detect(root: string): Target[] {
  const targets: Target[] = [];
  const packages: { dir: string; name?: string; asked: object }[] = [];
  for (const file of walk(root)) {
    if (!/[\\/]package\.json$/.test(file)) continue;
    const manifest = readJson(file);
    const asked = { ...manifest?.peerDependencies, ...manifest?.optionalDependencies, ...manifest?.devDependencies, ...manifest?.dependencies };
    packages.push({ dir: dirname(file), name: manifest?.name, asked });
    for (const [name, range] of Object.entries(asked)) {
      if (typeof range !== 'string') continue;
      const alias = /^npm:(.+)@([^@]*)$/.exec(range);
      if (alias && SDK_NAMES.includes(alias[1]!)) targets.push(resolve(root, dirname(file), name, range, alias[1], alias[2]));
      else if (SDK_NAMES.includes(name)) targets.push(resolve(root, dirname(file), name, range));
    }
  }
  const direct = new Set(targets.map((target) => target.dir));
  for (const target of targets) {
    const name = packages.find(({ dir }) => dir === target.dir)?.name;
    const users = packages.filter(({ dir, asked }) => name && name in asked && !direct.has(dir));
    if (users.length) target.usedBy = users.map(({ dir }) => relative(root, dir) || '.');
  }
  return targets;
}

/** A folder, an address or another package. Its lockfile entry can still show a normal version number. */
const FOREIGN = /^(file|link|portal|patch|npm):|\//;

function resolve(root: string, dir: string, name: string, range: string, source = name, version = range): Target {
  if (FOREIGN.test(version)) return { dir, name, source, range, version };
  const base = { dir, name, source, range };
  const manager = packageManager(root, dir);
  let unread: string | undefined;
  for (let at = dir; ; at = dirname(at)) {
    const present = LOCKFILES.filter(([, file]) => existsSync(join(at, file)));
    const inUse = present.filter(([tool]) => tool === manager);
    const found = (inUse.length ? inUse : present).map(([, file, read]) => {
      const lookup: Lookup = read(readFileSync(join(at, file), 'utf8'), relative(at, dir).replaceAll('\\', '/'));
      return { lockfile: relative(root, join(at, file)), version: lookup(name, range), baseVersion: lookup(BASE, undefined, name) };
    });
    const [first, ...others] = found.filter((entry) => entry.version);
    if (first && others.some((other) => other.version !== first.version)) {
      return { ...base, version, conflict: [first, ...others].map((entry) => `${entry.lockfile} has ${entry.version}`).join(', ') };
    }
    if (first) return { ...base, version: first.version!, baseVersion: first.baseVersion, lockfile: first.lockfile };
    unread ??= found[0]?.lockfile;
    if (at === root) return { ...base, version, unread };
  }
}

/** The tool that the nearest `packageManager` field names, such as `pnpm`. */
function packageManager(root: string, dir: string): string | undefined {
  for (let at = dir; ; at = dirname(at)) {
    const named = /^\w+/.exec(readJson(join(at, 'package.json'))?.packageManager ?? '')?.[0];
    if (named || at === root) return named;
  }
}

type Lookup = (name: string, range?: string, parent?: string) => string | undefined;

function npm(text: string, workspace: string): Lookup {
  const lock = parseOr(() => JSON.parse(text));
  // Same search as Node: the nearest node_modules folder wins.
  const nearest = (from: string, name: string): string | undefined => {
    for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
      const path = `${at ? `${at}/` : ''}node_modules/${name}`;
      if (lock?.packages?.[path]) return path;
      if (!at) return undefined;
    }
  };
  return (name, _range, parent) => {
    const path = nearest(parent ? nearest(workspace, parent) ?? workspace : workspace, name);
    if (path) return lock.packages[path].version;
    const old = lock?.dependencies; // lockfile version 1
    return old?.[parent ?? '']?.dependencies?.[name]?.version ?? old?.[name]?.version;
  };
}

function pnpm(text: string, workspace: string): Lookup {
  const lock = parseOr(() => parse(text));
  const importer = lock?.importers?.[workspace || '.'] ?? lock;
  return (name) => {
    const found = importer?.dependencies?.[name] ?? importer?.devDependencies?.[name];
    const direct = plainVersion(typeof found === 'string' ? found : found?.version);
    if (direct) return direct;
    const all = Object.keys(lock?.packages ?? {}).filter((key) => key.replace(/^\//, '').startsWith(`${name}@`));
    return all.length === 1 ? plainVersion(all[0]!.replace(/^\//, '').slice(name.length + 1)) : undefined;
  };
}

function yarn(text: string): Lookup {
  const plain = (wanted: string) => wanted.replace('@npm:', '@');
  const blocks = text.split(/\n(?=\S)/).map((block) => ({
    wanted: block.slice(0, block.indexOf('\n')).replace(/[":]+$|"/g, '').split(/,\s*/).map(plain),
    version: /^\s+version:?\s+"?([^"\s]+)/m.exec(block)?.[1],
  }));
  return (name, range) => {
    const all = blocks.filter(({ wanted }) => wanted.some((w) => w.startsWith(`${name}@`)));
    const exact = all.filter(({ wanted }) => wanted.includes(plain(`${name}@${range}`)));
    // With `resolutions` no entry has the range from package.json, but a single version is still certain.
    const versions = new Set((exact.length ? exact : all).map(({ version }) => version));
    return versions.size === 1 ? plainVersion([...versions][0]) : undefined;
  };
}

function bun(text: string, workspace: string): Lookup {
  const lock = parseOr(() => JSON.parse(text.replace(/,(?=\s*[}\]])/g, '')));
  const owner = lock?.workspaces?.[workspace]?.name;
  return (name, _range, parent) =>
    plainVersion([`${owner}/${parent}/${name}`, `${parent}/${name}`, `${owner}/${name}`, name].map((key) => lock?.packages?.[key]?.[0]).find(Boolean));
}

/** `13.3.0(react@19)` and `/stellar-sdk@13.3.0` become `13.3.0`. Links and Git addresses are not versions. */
const plainVersion = (value?: string) => /(?:^|@)(\d+\.\d+\.\d+[\w.+-]*)/.exec(value ?? '')?.[1];
const readJson = (file: string) => parseOr(() => JSON.parse(readFileSync(file, 'utf8')));
function parseOr(read: () => any): any {
  try { return read(); } catch { return undefined; }
}
