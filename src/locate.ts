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
  /** Files that TypeScript cannot read, and that name the SDK or a function that failed. */
  unreadable: string[];
}

export function openApp(root: string, dir: string, sdk: Sdk, nested: string[] = [], failed = new Set<string>()): App {
  const files = sources(dir, nested);
  const names = [sdk.name, ...[...failed].map(methodOf).filter((name) => DISTINCTIVE.test(name))];
  const unreadable = [...walk(dir)].filter((file) => {
    if (!/\.(vue|svelte|astro)$/.test(file)) return false;
    const text = readFileSync(file, 'utf8');
    return names.some((name) => text.includes(name));
  });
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
    const owner = sdkClass(declaration.parent, sdk);
    if (owner) return `${owner}.${symbol!.name}`;
  }
  return undefined;
}

/** The name of a class that the SDK declares, as the checks spell it. */
function sdkClass(node: ts.Node, sdk: Sdk): string | undefined {
  const file = node.getSourceFile().fileName;
  const { name } = node as { name?: ts.Identifier };
  // Up to version 15, `TransactionBuilder` and its neighbours come from a package of their own.
  if (!name?.text || !(file.includes(`node_modules/${sdk.name}/`) || file.includes('node_modules/@stellar/stellar-base/'))) return undefined;
  // SDK 12 calls both classes `Server`; later versions call them `RpcServer` and `HorizonServer`.
  const prefix = name.text !== 'Server' ? '' : file.includes('/horizon/') ? 'Horizon' : 'Rpc';
  return `${prefix}${name.text.replace(/^(Base|Raw)(?=EventResponse$)/, '')}`;
}

const methodOf = (api: string) => api.split('.')[1]!;
/** Classes that talk to the network. A call to one of their functions is worth naming when no check covers it. */
const NETWORK_CLASS = /^(RpcServer|HorizonServer|Client|AssembledTransaction)\./;

/** `covered` holds every function that a check tried. `alsoUsed` lists the ones the app calls and no check tried. */
export function locate({ root, sdk, files, program }: App, apis: Set<string>, covered = apis): { findings: Finding[]; alsoUsed: string[] } {
  const methods = new Map([...apis].map((api) => [methodOf(api), api]));
  const own = new Set(files.map((file) => file.split(sep).join('/')));
  const checker = program.getTypeChecker();
  const findings: Finding[] = [];
  const alsoUsed = new Set<string>();

  const classes = new Map<string, ts.Type>();
  for (const source of program.getSourceFiles()) {
    if (!own.has(source.fileName)) for (const node of source.statements) {
      const name = ts.isClassDeclaration(node) && sdkClass(node, sdk);
      if (name) classes.set(name, checker.getTypeAtLocation(node));
    }
  }
  /** The app wraps the SDK in an interface of its own, `interface Chain { getTransaction(hash: string): ... }`. */
  const hidesSdk = ({ name, object }: { name: ts.Node; object: ts.Node }, api: string): boolean => {
    const declared = checker.getSymbolAtLocation(name)?.declarations ?? [];
    const type = classes.get(api.split('.')[0]!);
    return !!type && declared.some((d) => own.has(d.getSourceFile().fileName) && (ts.isInterfaceDeclaration(d.parent) || ts.isTypeLiteralNode(d.parent))) &&
      checker.isTypeAssignableTo(type, checker.getNonNullableType(checker.getTypeAtLocation(object)));
  };

  for (const source of program.getSourceFiles()) {
    if (!own.has(source.fileName)) continue;
    const visit = (node: ts.Node): void => {
      const member = memberOf(node);
      const named = member && methods.get(member.name.text);
      const called = member && ts.isCallExpression(node.parent) && node.parent.expression === node;
      const api = member && (named || called) ? sdkApi(checker, member, sdk) : undefined;
      if (api && called && NETWORK_CLASS.test(api) && !covered.has(api)) alsoUsed.add(api);
      if (member && named) {
        const guess = !api && DISTINCTIVE.test(member.name.text) &&
          ((checker.getTypeAtLocation(member.object).flags & ts.TypeFlags.Any) !== 0 || hidesSdk(member, named));
        const match = api ?? (guess ? named : undefined);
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
  return { findings, alsoUsed: [...alsoUsed].sort() };
}
