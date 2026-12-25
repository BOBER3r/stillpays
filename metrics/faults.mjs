// Do the unit tests notice a mistake? Breaks one line at a time in a copy and runs the tests that should fail. About a minute.
//   npm run build && node metrics/faults.mjs
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
/** What goes wrong, in which file, the line, the broken line, and the test files to run. */
const FAULTS = [
  ['a failed test payment counts as a pass', 'judge.js', "check.id === 'payment' && check.verdict !== 'works'", "check.id === 'payment' && check.verdict === 'untested'", ['judge']],
  ['opening your own transaction counts as at risk', 'judge.js', 'check.id === DEPENDS_ON_ORIGIN)', 'false)', ['judge']],
  ['two lockfiles that disagree are ignored', 'detect.js', 'other.version !== first.version', 'false', ['detect', 'main']],
  ['the packageManager field is ignored', 'detect.js', 'inUse.length ? inUse : present', 'present', ['detect']],
  ['code in src/build is skipped', 'detect.js', "inSource || entry.name === 'src'", 'false', ['locate']],
  ['a call behind the app\'s own interface is missed', 'locate.js', '|| hidesSdk(member, named)', '', ['locate']],
  ['any object with the same method counts as the SDK', 'locate.js', 'checker.isTypeAssignableTo(type, checker.getNonNullableType(checker.getTypeAtLocation(object)))', 'true', ['locate']],
  ['the positions in a Vue file are counted from its script', 'component.js', "char : ' '", "char : ''", ['fix']],
  ['the scripts of an Astro page share their variables', 'component.js', "file.endsWith('.astro')", 'false', ['locate']],
  ['the shortcuts of SvelteKit and Vite are ignored', 'locate.js', '...shortcuts(dir), ', '', ['locate']],
  ['a default import of the SDK has no type', 'locate.js', '"const _default: typeof import(\'.\');"', "'const _default: any;'", ['locate']],
  ['a parameter without a type is not followed to the calls', 'locate.js', 'node.arguments?.forEach(', '[].forEach(', ['locate']],
  ['a field without a type is not followed to what is put into it', 'locate.js', 'put(node.left, node.right)', '0', ['locate']],
  ['every send() without a type counts', 'locate.js', 'object.getSourceFile().text.includes(`${written}.sign(`)', 'true', ['locate']],
  ['an old error with a new hint counts as a new one', 'fix.js', 'PLAIN.get(d.code) ?? ', '', ['fix']],
  ['a file that uses the other SDK package causes guesses', 'locate.js', '!usesOther && ', '', ['locate']],
  ['a hidden Git folder can run a command', 'fix.js', "['-c', 'safe.bareRepository=explicit', '-c', 'core.fsmonitor=false']", '[]', ['fix']],
  ['code is edited although both SDK packages are listed', 'fix.js', 'if (listsBoth(target))\n', 'if (false)\n', ['fix']],
  ['a package name can be a path', 'live.js', '!PACKAGE_NAME.test(name)', 'false', ['install']],
  ['the exit code is always 0', 'main.js', 'return exitCode(reports)', 'return 0', ['main']],
  ['files are changed without --fix', 'main.js', 'if (values.fix)\n        apply', 'if (true)\n        apply', ['main']],
  ['a failed transaction counts as a success', 'network.js', 'return { status, ledger }', "return { status: 'SUCCESS', ledger }", ['network']],
  ['"try again later" counts as sent', 'network.js', "sent.status !== 'TRY_AGAIN_LATER'", 'true', ['network']],
  ['work that is left is not shown', 'report.js', 'if (upgrade.left.length)', 'if (false)', ['judge']],
  ['a newer network looks like an ordinary outage', 'main.js', 'return code === 1 ? 1 : 3', 'return code', ['main']],
  ['a recorded result does not say that it is one', 'report.js', 'if (live.recorded)', 'if (false)', ['main']],
  ['the other stellar-base is ignored', 'results.js', 'parseInt(sdk.base) !== parseInt(found.base)', 'false', ['verdict']],
  ['a server that is behind is blamed on the app', 'network.js', '|not.?found|startLedger must be', '', ['verdict']],
  ['a file name can break the marks in a pull request', 'report.js', ".replace(/,/g, '%2C')", '', ['main']],
  ['the text for an AI agent forgets the lines that are left', 'report.js', '...(upgrade.left.length ? [[', '...(false ? [[', ['judge']],
  ['the new name of a function in SDK 17 is missed', 'checks.js', "'TransactionBuilder.fromXDR', 'TransactionBuilder.fromXdr'", "'TransactionBuilder.fromXDR'", ['locate']],
  ['nobody hears that 16.4.1 fails on W... addresses', 'judge.js', "check.id === 'address' && check.verdict === 'broken'", 'false', ['judge']],
];

/** Runs the tests on a copy, broken if there is a fault. Tells if they passed. */
function passes([, file, line, broken, tests]) {
  const copy = mkdtempSync(join(tmpdir(), 'stillpays-fault-'));
  cpSync(join(repo, 'dist'), join(copy, 'dist'), { recursive: true });
  for (const name of ['node_modules', 'wasm', 'metrics', 'package.json']) symlinkSync(join(repo, name), join(copy, name));
  if (file) {
    const path = join(copy, 'dist/src', file);
    const text = readFileSync(path, 'utf8');
    if (text.split(line).length !== 2) throw new Error(`${file} does not have exactly one: ${line}`);
    writeFileSync(path, text.replace(line, () => broken));
  }
  return new Promise((resolve) => {
    execFile(process.execPath, ['--preserve-symlinks', '--test', ...tests.map((name) => join(copy, `dist/test/${name}.test.js`))], (error) => {
      rmSync(copy, { recursive: true });
      resolve(!error);
    });
  });
}

const all = [...new Set(FAULTS.flatMap((fault) => fault[4]))];
if (!(await passes([, , , , all]))) throw new Error('the tests fail without a fault too');
const queue = [...FAULTS];
let noticed = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let fault = queue.shift(); fault; fault = queue.shift()) {
    const missed = await passes(fault);
    if (!missed) noticed++;
    console.log(`${missed ? 'MISSED ' : 'noticed'}  ${fault[0]}`);
  }
}));
console.log(`${noticed} of ${FAULTS.length} noticed`);
process.exitCode = noticed === FAULTS.length ? 0 : 1;
