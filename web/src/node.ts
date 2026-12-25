// Stand-ins for the parts of Node that the tool uses, so that the same code runs in a browser. The files are in memory.
// build.mjs puts this file in place of every Node module.
import path from 'path-browserify';

export const { basename, dirname, join, relative, resolve, sep } = path;

const files = new Map<string, { size: number; text?: string }>();
const folders = new Map<string, Map<string, boolean>>([['/', new Map()]]);

/** A file without a text is one that the page has not downloaded. It is only listed. */
export function put(file: string, size: number, text?: string): void {
  files.set(file, { size, text });
  for (let at = file, folder = false; at !== '/'; at = dirname(at), folder = true) {
    const parent = dirname(at);
    if (!folders.has(parent)) folders.set(parent, new Map());
    folders.get(parent)!.set(basename(at), folder);
  }
}

const entries = (dir: string) => [...folders.get(resolve('/', dir)) ?? []];
const textOf = (file: string) => files.get(resolve('/', file))?.text;
const isFolder = (dir: string) => folders.has(resolve('/', dir));

export const existsSync = (file: string) => textOf(file) !== undefined || isFolder(file);
export const statSync = (file: string) => files.get(file)!;
export const readdirSync = (dir: string) => entries(dir).map(([name, folder]) => ({ name, isDirectory: () => folder, isFile: () => !folder }));
export function readFileSync(file: string): string {
  const text = textOf(file);
  if (text === undefined) throw new Error(`${file} was not downloaded`);
  return text;
}

/** Only used to find the types of Node, which build.mjs puts there. */
export const createRequire = () => ({ resolve: (name: string) => `/compiler/node_modules/${name}` });

/** What the type checker asks its computer for. */
export const system = {
  args: [], newLine: '\n', useCaseSensitiveFileNames: true, write() {}, writeFile() {}, createDirectory() {}, exit() {},
  getExecutingFilePath: () => '/compiler/typescript.js', getCurrentDirectory: () => '/',
  resolvePath: (file: string) => resolve('/', file), realpath: (file: string) => file, readFile: textOf,
  fileExists: (file: string) => textOf(file) !== undefined, directoryExists: isFolder,
  getDirectories: (dir: string) => entries(dir).filter(([, folder]) => folder).map(([name]) => name), readDirectory: () => [],
};

// The page never changes a project, so it needs no Git and no way to write.
const absent = () => { throw new Error('not in a browser'); };
export { absent as accessSync, absent as execFileSync, absent as writeFileSync };
export const constants = {};
