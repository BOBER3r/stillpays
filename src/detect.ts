// Finds which SDK version a project really installs, from its lockfile.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parse } from 'yaml';

const SDK_NAMES = ['@stellar/stellar-sdk', 'stellar-sdk'];
const BASE = '@stellar/stellar-base';
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'coverage', 'vendor']);
const LOCKFILES = { 'package-lock.json': npm, 'pnpm-lock.yaml': pnpm, 'yarn.lock': yarn, 'bun.lock': bun } as const;

export interface Target {
  /** Folder of the package.json that asks for the SDK. */
  dir: string;
  name: string;
  /** What package.json asks for. */
  range: string;
  /** The locked version, or the range when there is no usable lockfile. */
  version: string;
  baseVersion?: string;
  lockfile?: string;
}

export function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name) && !entry.name.startsWith('.')) yield* walk(join(dir, entry.name));
    } else if (entry.isFile()) yield join(dir, entry.name);
  }
}

export function detect(root: string): Target[] {
  const targets: Target[] = [];
  for (const file of walk(root)) {
    if (!/[\\/]package\.json$/.test(file)) continue;
    const manifest = readJson(file);
    for (const name of SDK_NAMES) {
      const range = manifest?.dependencies?.[name] ?? manifest?.devDependencies?.[name] ?? manifest?.peerDependencies?.[name];
      if (typeof range === 'string') targets.push(resolve(root, dirname(file), name, range));
    }
  }
  return targets;
}

function resolve(root: string, dir: string, name: string, range: string): Target {
  for (let at = dir; ; at = dirname(at)) {
    for (const [lockfile, read] of Object.entries(LOCKFILES)) {
      const path = join(at, lockfile);
      if (!existsSync(path)) continue;
      const lookup = read(readFileSync(path, 'utf8'), relative(at, dir).replaceAll('\\', '/'));
      const version = lookup(name, range);
      if (version) return { dir, name, range, version, baseVersion: lookup(BASE, undefined, name), lockfile: relative(root, path) };
    }
    if (at === root) return { dir, name, range, version: range };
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
  const blocks = text.split(/\n(?=\S)/);
  return (name, range) => {
    const versions = blocks
      .filter((block) => {
        const wanted = block.slice(0, block.indexOf('\n')).replace(/[":]+$|"/g, '').split(/,\s*/).map((w) => w.replace('@npm:', '@'));
        return wanted.some((w) => (range ? w === `${name}@${range}` : w.startsWith(`${name}@`)));
      })
      .map((block) => /^\s+version:?\s+"?([^"\s]+)/m.exec(block)?.[1]);
    return new Set(versions).size === 1 ? plainVersion(versions[0]) : undefined;
  };
}

function bun(text: string): Lookup {
  return (name) => plainVersion(new RegExp(`^\\s*"${name}": \\["${name}@([^"]+)"`, 'm').exec(text)?.[1]);
}

/** `13.3.0(react@19)` becomes `13.3.0`. Links and Git addresses are not versions. */
const plainVersion = (value?: string) => /^\d+\.\d+\.\d+[\w.+-]*/.exec(value ?? '')?.[0];
const readJson = (file: string) => parseOr(() => JSON.parse(readFileSync(file, 'utf8')));
function parseOr(read: () => any): any {
  try { return read(); } catch { return undefined; }
}
