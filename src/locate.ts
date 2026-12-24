// Finds the lines in an app that call SDK functions which failed in the live test.
// It type-checks the source against the exact SDK version that was tested, so `getTransaction` on
// another library's object is not a match. The app's code is only read, never run.
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { walk } from './detect.js';
import type { Sdk } from './live.js';

// SDK types mention Node's Buffer, and the app's own node_modules may not be installed.
const NODE_TYPES = dirname(dirname(createRequire(import.meta.url).resolve('@types/node/package.json')));

/** Names that are worth a guess when the type is unknown. `from` or `payments` could be anything. */
const DISTINCTIVE = /^(get|poll|load|submit|signAnd)|^(pagingToken|inSuccessfulContractCall)$/;

export interface Finding {
  file: string;
  line: number;
  code: string;
  api: string;
  /** False when the object's type is unknown and only the name matches. */
  sure: boolean;
}

/** The app's own source files, without the packages inside it that ask for their own SDK version. */
export function sources(dir: string, nested: string[]): string[] {
  const inner = nested.filter((other) => other.startsWith(dir + sep)).map((other) => other + sep);
  return [...walk(dir)].filter((file) =>
    /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$|\.min\.js$/.test(file) &&
    !inner.some((other) => file.startsWith(other)) && statSync(file).size < 1_000_000);
}

/** One folder that asks for the SDK, type-checked against the version it uses. */
export interface App {
  root: string;
  dir: string;
  sdk: Sdk;
  files: string[];
  program: ts.Program;
  /** Files that use the SDK and that TypeScript cannot read. */
  unreadable: string[];
}

export function openApp(root: string, dir: string, sdk: Sdk, nested: string[] = []): App {
  const files = sources(dir, nested);
  const unreadable = [...walk(dir)].filter((file) => /\.(vue|svelte|astro)$/.test(file) && readFileSync(file, 'utf8').includes(sdk.name));
  return { root, dir, sdk, files, program: createProgram(dir, sdk, files), unreadable: unreadable.map((file) => relative(root, file)) };
}

/** `changed` replaces the text of some files in memory. */
export function createProgram(dir: string, sdk: Sdk, files: string[], changed = new Map<string, string>()): ts.Program {
  const configFile = ts.findConfigFile(dir, ts.sys.fileExists);
  const own = configFile?.startsWith(dir) ? ts.readConfigFile(configFile, ts.sys.readFile).config : undefined;
  // Follows `extends`. Only the path aliases are used.
  const { paths, baseUrl, pathsBasePath } = ts.parseJsonConfigFileContent(own ?? {}, { ...ts.sys, readDirectory: () => [] }, dirname(configFile ?? dir)).options;
  const options: ts.CompilerOptions = {
    allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, strict: true, types: ['node'], typeRoots: [NODE_TYPES],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve, esModuleInterop: true, allowImportingTsExtensions: true, resolveJsonModule: true,
    ...(paths && { paths, baseUrl, pathsBasePath }),
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile;
  host.readFile = (file) => changed.get(file) ?? readFile(file);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (file, target, ...rest) => changed.has(file)
    ? ts.createSourceFile(file, changed.get(file)!, target, true)
    : getSourceFile(file, target, ...rest);
  const insideSdk = join(sdk.dir, 'index.ts');
  host.resolveModuleNameLiterals = (names, containingFile) => names.map(({ text }) => {
    const from = text === sdk.name || text.startsWith(`${sdk.name}/`) ? insideSdk : containingFile;
    return ts.resolveModuleName(text, from, options, host);
  });
  return ts.createProgram(files, options, host);
}

/** The name in `object.name`, `object['name']` and `const { name } = object`, with the object it is read from. */
export function memberOf(node: ts.Node): { name: ts.Node & { text: string }; object: ts.Node } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { name: node.name, object: node.expression };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) return { name: node.argumentExpression, object: node.expression };
  if (!ts.isBindingElement(node) || !ts.isObjectBindingPattern(node.parent)) return undefined;
  const name = node.propertyName ?? node.name;
  return ts.isIdentifier(name) ? { name, object: node.parent } : undefined;
}

/** `RpcServer.getTransaction` for a method that the SDK declares, whatever the app calls its variable. */
export function sdkApi(checker: ts.TypeChecker, { name, object }: { name: ts.Node & { text: string }; object: ts.Node }, sdk: Sdk): string | undefined {
  const symbol = ts.isObjectBindingPattern(object) ? checker.getTypeAtLocation(object).getProperty(name.text) : checker.getSymbolAtLocation(name);
  for (const declaration of symbol?.declarations ?? []) {
    const file = declaration.getSourceFile().fileName;
    if (!file.includes(`node_modules/${sdk.name}/`)) continue;
    const owner = declaration.parent as { name?: ts.Identifier };
    if (!owner.name || !symbol) continue;
    // SDK 12 calls both classes `Server`; later versions call them `RpcServer` and `HorizonServer`.
    const prefix = owner.name.text !== 'Server' ? '' : file.includes('/horizon/') ? 'Horizon' : 'Rpc';
    return `${prefix}${owner.name.text.replace(/^(Base|Raw)(?=EventResponse$)/, '')}.${symbol.name}`;
  }
  return undefined;
}

export function locate({ root, sdk, files, program }: App, apis: Set<string>): Finding[] {
  const methods = new Map([...apis].map((api) => [api.split('.')[1]!, api]));
  const own = new Set(files.map((file) => file.split(sep).join('/')));
  const checker = program.getTypeChecker();
  const findings: Finding[] = [];
  for (const source of program.getSourceFiles()) {
    if (!own.has(source.fileName)) continue;
    const visit = (node: ts.Node): void => {
      const member = memberOf(node);
      if (member && methods.has(member.name.text)) {
        const api = sdkApi(checker, member, sdk);
        const untyped = !api && DISTINCTIVE.test(member.name.text) && (checker.getTypeAtLocation(member.object).flags & ts.TypeFlags.Any) !== 0;
        const match = api ?? (untyped ? methods.get(member.name.text) : undefined);
        if (match && apis.has(match)) {
          const { line } = source.getLineAndCharacterOfPosition(member.name.getStart());
          findings.push({
            file: relative(root, source.fileName), line: line + 1, api: match, sure: !!api,
            code: source.text.split('\n')[line]!.trim().slice(0, 120),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return findings;
}
