// Plans the smallest upgrade: which lines can be rewritten safely, and which ones need a person.
// Nothing is written until `apply`. The plan is type-checked in memory first.
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';
import { fileOf } from './component.js';
import type { Target } from './detect.js';
import type { Sdk } from './live.js';
import { type App, createProgram, memberOf, sdkNames } from './locate.js';

const NEW_NAME = '@stellar/stellar-sdk';

export interface Edit { file: string; line: number; from: string; to: string; start: number; end: number }
export interface Problem { file: string; line: number; message: string }
export interface Upgrade { version: string; edits: Edit[]; left: Problem[] }

export function planUpgrade(app: App, target: Target, next: Sdk): Upgrade {
  const { root, files, program } = app;
  const inApp = new Set(files);
  const byHand = pins(root, target);
  // With both package names listed, changed imports would use the other entry, which was not tested.
  if (listsBoth(target)) return { version: next.version, edits: [], left: byHand };
  const nameInSdk = sdkNames(app);
  const edits = [
    ...manifestEdits(root, target, next.version),
    ...program.getSourceFiles().filter((s) => inApp.has(s.fileName)).flatMap((s) => codeEdits(app, s, nameInSdk)),
  ];
  const after = createProgram(target.dir, next, files, contents(root, edits));
  return { version: next.version, edits, left: [...byHand, ...newProblems(root, inApp, program, after)] };
}

const listsBoth = ({ name, dir }: Target) => name !== NEW_NAME && readFileSync(join(dir, 'package.json'), 'utf8').includes(`"${NEW_NAME}"`);

function manifestEdits(root: string, target: Target, version: string): Edit[] {
  const path = join(target.dir, 'package.json');
  const text = readFileSync(path, 'utf8');
  const entry = new RegExp(`"${escape(target.name)}"(\\s*:\\s*)"${escape(target.range)}"`, 'g');
  return [...text.matchAll(entry)].map((match) =>
    edit(root, path, text, match.index, match[0], `"${NEW_NAME}"${match[1]}"^${version}"`));
}

const NAMES_SDK = /"[^"]*stellar-(sdk|base)[^"]*":/;

/** Entries that Stillpays leaves alone, although they can stop the upgrade. */
function pins(root: string, target: Target): Problem[] {
  const inManifests = [...new Set([root, target.dir])].map((dir) => join(dir, 'package.json')).filter(existsSync).flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    const manifest = JSON.parse(text);
    const problem = (key: string, message: string) => {
      const at = text.indexOf(`"${key}"`);
      return { file: relative(root, path), line: text.slice(0, at).split('\n').length, message };
    };
    return [
      ...['overrides', 'resolutions', 'pnpm'].filter((key) => NAMES_SDK.test(JSON.stringify(manifest[key] ?? '')))
        .map((key) => problem(key, `"${key}" pins the SDK or stellar-base. Change it to the new version, or remove it.`)),
      ...(dirname(path) === target.dir && listsBoth(target)
        ? [problem(target.name, `${NEW_NAME} is already listed too. Remove ${target.name} and keep one.`)] : []),
    ];
  });
  const file = 'pnpm-workspace.yaml';
  const lines = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '';
  if (!lines || !NAMES_SDK.test(JSON.stringify(parse(lines)?.overrides ?? ''))) return inManifests;
  return [...inManifests, { file, line: lines.split('\n').findIndex((line) => line.startsWith('overrides')) + 1,
    message: '"overrides" pins the SDK or stellar-base. Change it to the new version, or remove it.' }];
}

function codeEdits({ root, program, sdk: own }: App, source: ts.SourceFile, nameInSdk: ReturnType<typeof sdkNames>): Edit[] {
  const checker = program.getTypeChecker();
  const edits: Edit[] = [];
  const replace = (node: ts.Node, to: string) =>
    edits.push(edit(root, fileOf(source.fileName), source.text, node.getStart(source), node.getText(source), to));
  const isSdk = (node?: ts.Node): node is ts.StringLiteral =>
    !!node && ts.isStringLiteral(node) && (node.text === own.name || node.text.startsWith(`${own.name}/`));

  const visit = (node: ts.Node): void => {
    // Import paths: the package was renamed, and the smaller builds became the default.
    if (isSdk(node) && isModulePath(node)) {
      const path = node.text.replace(own.name, NEW_NAME).replace(/\/(minimal|no-axios|no-eventsource)(?=\/|$)/, '');
      const quote = node.getText(source)[0]!;
      if (path !== node.text) replace(node, `${quote}${path}${quote}`);
    }
    // `SorobanRpc` became `rpc`. Keeping the old local name leaves the rest of the file untouched.
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === 'SorobanRpc' && isSdk(node.parent.parent.parent.moduleSpecifier as ts.Node)) {
      replace(node.propertyName ?? node.name, node.propertyName ? 'rpc' : 'rpc as SorobanRpc');
    }
    if (ts.isBindingElement(node) && !node.propertyName && node.name.getText(source) === 'SorobanRpc' && requires(node.parent.parent, isSdk)) {
      replace(node.name, 'rpc: SorobanRpc');
    }
    if (ts.isPropertyAccessExpression(node) || ts.isQualifiedName(node)) {
      const name = ts.isQualifiedName(node) ? node.right : node.name;
      const declared = name.text === 'SorobanRpc' && checker.getSymbolAtLocation(name)?.declarations?.[0]?.getSourceFile().fileName;
      if (declared && declared.includes(`node_modules/${own.name}/`)) replace(name, 'rpc');
    }
    // The network stopped sending `pagingToken`. `id` holds the same position and is accepted as a cursor.
    const member = memberOf(node);
    if (member?.name.text === 'pagingToken' && nameInSdk(member) === 'EventResponse.pagingToken') {
      const shorthand = ts.isBindingElement(node) && !node.propertyName;
      replace(member.name, shorthand ? 'id: pagingToken' : ts.isStringLiteral(member.name) ? "'id'" : 'id');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return edits;
}

const isModulePath = ({ parent }: ts.Node) =>
  ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent) ||
  (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
  (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword || parent.expression.getText() === 'require'));

const requires = (node: ts.Node, isSdk: (n?: ts.Node) => boolean) =>
  ts.isVariableDeclaration(node) && !!node.initializer && ts.isCallExpression(node.initializer) &&
  node.initializer.expression.getText() === 'require' && isSdk(node.initializer.arguments[0]);

/** The numbers of errors that end in "Did you mean ...?", with the number of the same error without this hint. */
const PLAIN = new Map([[2552, 2304], [2614, 2305], [2724, 2305], [2551, 2339]]);

/** Type errors that the upgrade adds. Edits never add or remove lines, so line numbers can be compared. */
function newProblems(root: string, files: Set<string>, before: ts.Program, after: ts.Program): Problem[] {
  const list = (program: ts.Program) => program.getSourceFiles().filter((s) => files.has(s.fileName)).flatMap((source) =>
    program.getSemanticDiagnostics(source).map((d) => {
      const file = relative(root, fileOf(source.fileName));
      const line = source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1;
      const message = ts.flattenDiagnosticMessageText(d.messageText, ' ').replace(/import\("[^"]*"\)\.?/g, '').slice(0, 160);
      // Without the message: TypeScript can word the same error differently the second time.
      return { key: `${file}:${line}:${PLAIN.get(d.code) ?? d.code}`, file, line, message };
    }));
  const known = new Set(list(before).map((problem) => problem.key));
  const seen = new Set<string>();
  return list(after).filter(({ key }) => !known.has(key) && !seen.has(key) && seen.add(key)).map(({ key, ...problem }) => problem);
}

/** The new text of every file that the plan changes, by absolute path. */
function contents(root: string, edits: Edit[]): Map<string, string> {
  const texts = new Map<string, string>();
  for (const [file, own] of Map.groupBy(edits, (e) => join(root, e.file))) {
    let text = readFileSync(file, 'utf8');
    for (const e of own.toSorted((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.to + text.slice(e.end);
    texts.set(file, text);
  }
  return texts;
}

/** Writes the plan. It stops before the first file unless Git can bring back every one of them. */
export function apply(root: string, edits: Edit[]): void {
  const texts = contents(root, edits);
  const unsafe = [...texts.keys()].filter((file) => !cleanInGit(file)).map((file) => relative(root, file));
  if (unsafe.length) throw new Error(`nothing was written. Commit these files first, so that you can undo the change:\n  ${unsafe.join('\n  ')}`);
  for (const file of texts.keys()) accessSync(file, constants.W_OK);
  for (const [file, text] of texts) writeFileSync(file, text);
}

/** A folder of settings that a project brings along must not make Git run a command. */
const SAFE_GIT = ['-c', 'safe.bareRepository=explicit', '-c', 'core.fsmonitor=false'];

function cleanInGit(file: string): boolean {
  const git = (...args: string[]) => execFileSync('git', [...SAFE_GIT, ...args, '--', basename(file)], { cwd: dirname(file), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git('ls-files', '--error-unmatch');
    return git('status', '--porcelain') === '';
  } catch {
    return false; // not in Git
  }
}

function edit(root: string, path: string, text: string, start: number, from: string, to: string): Edit {
  return { file: relative(root, path), line: text.slice(0, start).split('\n').length, from, to, start, end: start + from.length };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
