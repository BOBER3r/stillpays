// Bundles the sample app's own payment code twice, once per SDK version, next to the page.
import { cpSync, mkdirSync } from 'node:fs';
import { build, context } from 'esbuild';

process.chdir(import.meta.dirname);
mkdirSync('dist', { recursive: true });
cpSync('index.html', 'dist/index.html');

const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, logLevel: 'warning', outdir: 'dist' };
const shop = (sdk) => ({
  ...common, entryPoints: { [sdk]: 'src/shop.ts' }, alias: { '@stellar/stellar-sdk': sdk }, inject: ['src/buffer.ts'], define: { global: 'globalThis' },
});
await Promise.all([build(shop('sdk-13')), build(shop('sdk-16'))]);

const page = { ...common, entryPoints: ['src/main.ts', 'src/style.css'], loader: { '.woff2': 'file' } };
if (process.argv.includes('--serve')) {
  const { port } = await (await context(page)).serve({ servedir: 'dist', port: 4173 });
  console.log(`http://localhost:${port}`);
} else await build(page);
