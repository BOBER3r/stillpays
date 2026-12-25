// Finds the lines in an app that call SDK functions which failed in the live test.
// It type-checks the source against the exact SDK version that was tested, so `getTransaction` on
// another library's object is not a match. The app's code is only read, never run.
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import ts from 'typescript';
import { codeOf, fileOf } from './component.js';
import { SDK_NAMES, walk } from './detect.js';
import type { Sdk } from './live.js';

// SDK types mention Node's Buffer, and the app's own node_modules may not be installed.
const NODE_TYPES = dirname(dirname(createRequire(import.meta.url).resolve('@types/node/package.json')));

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
    /\.([cm]?[jt]sx?|vue|svelte|astro)$/.test(file) && !/\.d\.[cm]?ts$|\.min\.js$/.test(file) &&
    !inner.some((other) => file.startsWith(other)) && statSync(file).size < 1_000_000);
}

/** One folder that asks for the SDK, type-checked against the version it uses. */
export interface App {
  root: string;
  dir: string;
  sdk: Sdk;
  /** The names that TypeScript knows the files by. `fileOf` gives the file on disk. */
  files: string[];
  program: ts.Program;
}

export function openApp(root: string, dir: string, sdk: Sdk, nested: string[] = []): App {
  const files = sources(dir, nested).flatMap((file) => codeOf(file, readFileSync(file, 'utf8')).map(({ name }) => name));
  return { root, dir, sdk, files, program: createProgram(dir, sdk, files) };
}

/** Shortcuts in imports that SvelteKit, Vite and Nuxt set up themselves, so no config file in the project has to name them. */
const shortcuts = (dir: string) => ({ '$lib': [`${dir}/src/lib`], '$lib/*': [`${dir}/src/lib/*`], '@/*': [`${dir}/src/*`, `${dir}/*`], '~/*': [`${dir}/src/*`, `${dir}/app/*`, `${dir}/*`] });

/** `changed` replaces the text of some files in memory. */
export function createProgram(dir: string, sdk: Sdk, files: string[], changed = new Map<string, string>()): ts.Program {
  const configFile = ts.findConfigFile(dir, ts.sys.fileExists);
  const own = configFile?.startsWith(dir) ? ts.readConfigFile(configFile, ts.sys.readFile).config : undefined;
  // Follows `extends`. Only the path aliases are used.
  const { paths, baseUrl, pathsBasePath = dir } = ts.parseJsonConfigFileContent(own ?? {}, { ...ts.sys, readDirectory: () => [] }, dirname(configFile ?? dir)).options;
  const options: ts.CompilerOptions = {
    allowJs: true, checkJs: true, noEmit: true, skipLibCheck: true, strict: true, types: ['node'], typeRoots: [NODE_TYPES],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve, esModuleInterop: true, allowImportingTsExtensions: true, resolveJsonModule: true,
    paths: { ...shortcuts(dir), ...paths }, baseUrl, pathsBasePath,
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile;
  host.readFile = (name) => {
    const file = fileOf(name);
    const text = changed.get(file) ?? readFile(file);
    if (text !== undefined && name !== file) return codeOf(file, text).find((part) => part.name === name)?.text;
    // The SDK gives its default export no type, but it is the same as `import * as`.
    return file.includes(`node_modules/${sdk.name}/`) ? text?.replace('const _default: any;', "const _default: typeof import('.');") : text;
  };
  const insideSdk = join(sdk.dir, 'index.ts');
  host.resolveModuleNameLiterals = (names, containingFile) => names.map(({ text }) => {
    const from = text === sdk.name || text.startsWith(`${sdk.name}/`) ? insideSdk : containingFile;
    return ts.resolveModuleName(text, from, options, host);
  });
  return ts.createProgram(files, options, host);
}

interface Member { name: ts.Node & { text: string }; object: ts.Node }

/** The name in `object.name`, `object['name']` and `const { name } = object`, with the object it is read from. */
export function memberOf(node: ts.Node): Member | undefined {
  if (ts.isPropertyAccessExpression(node)) return { name: node.name, object: node.expression };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) return { name: node.argumentExpression, object: node.expression };
  if (!ts.isBindingElement(node) || !ts.isObjectBindingPattern(node.parent)) return undefined;
  const name = node.propertyName ?? node.name;
  return ts.isIdentifier(name) ? { name, object: node.parent } : undefined;
}

/** Names what a member is in the SDK: `RpcServer.getTransaction`, whatever the app calls its variable. */
export function sdkNames({ program, files, sdk }: App): (member: Member) => string | undefined {
  const checker = program.getTypeChecker();
  let values: Map<ts.Symbol, ts.Expression[]> | undefined;
  /** The type of an object, or the types of what the app puts into it if it has none. */
  const typesOf = (object: ts.Node, seen = new Set<ts.Node>()): ts.Type[] => {
    const type = checker.getTypeAtLocation(object);
    if (!isUnknown(type)) return [checker.getNonNullableType(type)];
    if (seen.has(object)) return [];
    seen.add(object);
    const from = ts.isAsExpression(object) || ts.isParenthesizedExpression(object) || ts.isNonNullExpression(object) ? [object.expression]
      : ts.isBinaryExpression(object) ? [object.left, object.right]
      : (values ??= valuesIn(program, files)).get(symbolOf(checker, object)!) ?? [];
    return from.flatMap((value) => typesOf(value, seen));
  };
  return ({ name, object }) => {
    for (const type of typesOf(object)) for (const declaration of type.getProperty(name.text)?.declarations ?? []) {
      const owner = sdkClass(declaration.parent, sdk);
      if (owner) return `${owner}.${name.text}`;
    }
    return undefined;
  };
}

const isUnknown = (type: ts.Type) => (type.flags & ts.TypeFlags.Any) !== 0;

function symbolOf(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** Everything that the app puts into its variables, fields and parameters. */
function valuesIn(program: ts.Program, files: string[]): Map<ts.Symbol, ts.Expression[]> {
  const checker = program.getTypeChecker();
  const values = new Map<ts.Symbol, ts.Expression[]>();
  const put = (into: ts.Node | undefined, value: ts.Expression | undefined) => {
    const symbol = into && value && symbolOf(checker, into);
    if (symbol) values.set(symbol, [...values.get(symbol) ?? [], value]);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node)) put(node.name, node.initializer);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) put(node.left, node.right);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const called = checker.getResolvedSignature(node)?.declaration;
      node.arguments?.forEach((argument, i) => put(called?.parameters[i]?.name as ts.Node | undefined, argument));
    }
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(program.getSourceFile(file)!);
  return values;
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

/** Without a type, a name like `getTransaction` is worth a guess. `send` or `from` could be anything, so the rest of the line has to fit too. */
function looksLikeSdk({ name, object }: Member, api: string): boolean {
  if (/^(get|poll|load|submit|signAnd|simulate|prepare)|^(pagingToken|inSuccessfulContractCall)$/.test(name.text)) return true;
  const [owner, written] = [api.split('.')[0]!, object.getText()];
  if (owner === 'RpcServer') return /server|rpc/i.test(written);
  // `contract.Client.from(...)` and `TransactionBuilder.fromXDR(...)` name the class.
  if (owner === 'Client' || owner === 'TransactionBuilder') return written.split('.').at(-1) === owner;
  // `server.payments().forAccount(...)`, and `tx.send()` after `tx.sign()`. Neither gets an argument.
  const call = name.parent.parent;
  return ts.isCallExpression(call) && call.expression === name.parent && !call.arguments.length &&
    (owner === 'HorizonServer' || object.getSourceFile().text.includes(`${written}.sign(`));
}

/** `covered` holds every function that a check tried. `alsoUsed` lists the ones the app calls and no check tried. */
export function locate(app: App, apis: Set<string>, covered = apis): { findings: Finding[]; alsoUsed: string[] } {
  const { root, sdk, files, program } = app;
  const nameInSdk = sdkNames(app);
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
  const hidesSdk = ({ name, object }: Member, api: string): boolean => {
    const declared = checker.getSymbolAtLocation(name)?.declarations ?? [];
    const type = classes.get(api.split('.')[0]!);
    return !!type && declared.some((d) => own.has(d.getSourceFile().fileName) && (ts.isInterfaceDeclaration(d.parent) || ts.isTypeLiteralNode(d.parent))) &&
      checker.isTypeAssignableTo(type, checker.getNonNullableType(checker.getTypeAtLocation(object)));
  };

  for (const source of program.getSourceFiles()) {
    if (!own.has(source.fileName)) continue;
    // With both SDK packages in one package.json, each is checked on its own. A file that uses the other one is no reason to guess here.
    const imports = (name: string) => new RegExp(`['"]${name}['"/]`).test(source.text);
    const usesOther = !imports(sdk.name) && SDK_NAMES.some((name) => name !== sdk.name && imports(name));
    const visit = (node: ts.Node): void => {
      const member = memberOf(node);
      const named = member && methods.get(member.name.text);
      const called = member && ts.isCallExpression(node.parent) && node.parent.expression === node;
      const api = member && (named || called) ? nameInSdk(member) : undefined;
      if (api && called && NETWORK_CLASS.test(api) && !covered.has(api)) alsoUsed.add(api);
      if (member && named) {
        const guess = !api && !usesOther && looksLikeSdk(member, named) && (isUnknown(checker.getTypeAtLocation(member.object)) || hidesSdk(member, named));
        const match = api ?? (guess ? named : undefined);
        if (match && apis.has(match)) {
          const { line } = source.getLineAndCharacterOfPosition(member.name.getStart());
          findings.push({
            file: relative(root, fileOf(source.fileName)), line: line + 1, api: match, sure: !!api,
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
