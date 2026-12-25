// Builds the page into dist/: the page itself, its two workers, and the files that they load.
//   npm ci && npm run build && npm ci --prefix web && npm run build --prefix web
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build, context } from 'esbuild';
import { installSdk } from '../dist/src/live.js';

process.chdir(import.meta.dirname);
mkdirSync('dist/sdk', { recursive: true });
for (const file of ['index.html', 'icon.svg', 'icon.png']) cpSync(file, `dist/${file}`);
cpSync('../metrics/results.json', 'dist/results.json');
cpSync('../wasm/stillpays_canary.wasm', 'dist/canary.wasm');

/** Every file in a folder that `wanted` accepts, by its path from `root`. */
const pack = (root, folders, wanted) => Object.fromEntries(folders.map((folder) => join(root, folder)).filter(existsSync).flatMap((folder) =>
  readdirSync(folder, { recursive: true }).filter((file) => wanted.test(file)).map((file) => join(folder, file)))
  .map((file) => [relative(root, file), readFileSync(file, 'utf8')]));
const save = (name, files) => writeFileSync(`dist/${name}.json`, JSON.stringify(files));

save('sample', pack('../examples/coffee-shop', ['.'], /^(package(-lock)?\.json|tsconfig\.json|src\/.*)$/));
save('compiler', {
  ...pack('../node_modules/typescript/lib', ['.'], /^lib\..*d\.ts$/),
  ...pack('..', ['node_modules/@types/node', 'node_modules/undici-types'], /(\.d\.ts|package\.json)$/),
});
// Of each SDK release: its types for the scanner, and its own build for browsers for the live test.
const { versions } = JSON.parse(readFileSync('dist/results.json', 'utf8'));
const queue = versions.map(({ version }) => version).filter((version) => !existsSync(`dist/sdk/${version}.js`));
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let version = queue.pop(); version; version = queue.pop()) {
    const { dir } = await installSdk('@stellar/stellar-sdk', version);
    const packages = ['@stellar', 'bignumber.js', 'axios', 'feaxios', '@types'].map((name) => `node_modules/${name}`);
    save(`sdk/${version}`, pack(dir, packages, /(\.d\.ts|package\.json)$/));
    cpSync(join(dir, 'node_modules/@stellar/stellar-sdk/dist/stellar-sdk.min.js'), `dist/sdk/${version}.js`);
  }
}));

const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, logLevel: 'warning', outdir: 'dist' };
const forSdk = { inject: ['src/buffer.ts'], define: { global: 'globalThis' } };
const shop = (sdk) => ({ ...common, ...forSdk, entryPoints: { [sdk]: 'src/shop.ts' }, alias: { '@stellar/stellar-sdk': sdk } });
const NODE = ['child_process', 'crypto', 'fs', 'inspector', 'module', 'os', 'path', 'perf_hooks', 'url'];
await Promise.all([
  build(shop('sdk-13')), build(shop('sdk-16')),
  build({ ...common, ...forSdk, entryPoints: ['src/prove.ts'] }),
  build({ ...common, entryPoints: ['src/scan.ts'], alias: Object.fromEntries(NODE.flatMap((name) => [[name, './src/node.ts'], [`node:${name}`, './src/node.ts']])),
    define: { 'import.meta.url': '""', 'process.env.NODE_ENV': '"production"' } }),
]);

const page = { ...common, entryPoints: ['src/main.ts', 'src/style.css'], loader: { '.woff2': 'file' } };
if (process.argv.includes('--serve')) {
  const { port } = await (await context(page)).serve({ servedir: 'dist', port: 4173 });
  console.log(`http://localhost:${port}`);
} else await build(page);
