// Plans the smallest upgrade: which lines can be rewritten safely, and which ones need a person.
// Nothing is written until `apply`. The plan is type-checked in memory first.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import type { Target } from './detect.js';
import type { Sdk } from './live.js';
import { createProgram, memberOf, sdkApi, sources } from './locate.js';

const NEW_NAME = '@stellar/stellar-sdk';

export interface Edit { file: string; line: number; from: string; to: string; start: number; end: number }
export interface Problem { file: string; line: number; message: string }
export interface Upgrade { version: string; edits: Edit[]; left: Problem[] }

export function planUpgrade(root: string, target: Target, own: Sdk, next: Sdk, nested: string[] = []): Upgrade {
  const files = sources(target.dir, nested);
  const program = createProgram(target.dir, own, files);
  const inApp = new Set(files);
  const edits = [
    ...manifestEdits(root, target, next.version),
    ...program.getSourceFiles().filter((s) => inApp.has(s.fileName)).flatMap((s) => codeEdits(root, s, program.getTypeChecker(), own)),
  ];
  const after = createProgram(target.dir, next, files, contents(root, edits));
  return { version: next.version, edits, left: newProblems(root, inApp, program, after) };
}

function manifestEdits(root: string, target: Target, version: string): Edit[] {
  const path = join(target.dir, 'package.json');
  const text = readFileSync(path, 'utf8');
  const entry = new RegExp(`"${target.name}"(\\s*:\\s*)"${escape(target.range)}"`, 'g');
  return [...text.matchAll(entry)].map((match) =>
    edit(root, path, text, match.index, match[0], `"${NEW_NAME}"${match[1]}"^${version}"`));
}

function codeEdits(root: string, source: ts.SourceFile, checker: ts.TypeChecker, own: Sdk): Edit[] {
  const edits: Edit[] = [];
  const replace = (node: ts.Node, to: string) =>
    edits.push(edit(root, source.fileName, source.text, node.getStart(source), node.getText(source), to));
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
    if (member?.name.text === 'pagingToken' && sdkApi(checker, member, own) === 'EventResponse.pagingToken') {
      const shorthand = ts.isBindingElement(node) && !node.propertyName;
      replace(member.name, shorthand ? 'id: pagingToken' : 'id');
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

/** Type errors that the upgrade adds. Edits never add or remove lines, so line numbers can be compared. */
function newProblems(root: string, files: Set<string>, before: ts.Program, after: ts.Program): Problem[] {
  const list = (program: ts.Program) => program.getSourceFiles().filter((s) => files.has(s.fileName)).flatMap((source) =>
    program.getSemanticDiagnostics(source).map((d) => ({
      key: `${source.fileName}:${source.getLineAndCharacterOfPosition(d.start ?? 0).line}:${d.code}`,
      file: relative(root, source.fileName),
      line: source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' ').replace(/import\("[^"]*"\)\.?/g, '').slice(0, 160),
    })));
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

export function apply(root: string, edits: Edit[]): void {
  const texts = contents(root, edits);
  const dirty = changedInGit(root, [...texts.keys()]);
  if (dirty) throw new Error(`these files have changes that are not committed, so nothing was written:\n${dirty}`);
  for (const [file, text] of texts) writeFileSync(file, text);
}

function changedInGit(root: string, files: string[]): string {
  try {
    return execFileSync('git', ['status', '--porcelain', '--', ...files], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return ''; // not a Git repository
  }
}

function edit(root: string, path: string, text: string, start: number, from: string, to: string): Edit {
  return { file: relative(root, path), line: text.slice(0, start).split('\n').length, from, to, start, end: start + from.length };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
