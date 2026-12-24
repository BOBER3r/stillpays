import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Writes a small project into a temp folder. */
export function project(files: Record<string, string | object>): string {
  const root = mkdtempSync(join(tmpdir(), 'stillworks-test-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

/** Commits everything, as `--fix` asks for. */
export function commit(root: string): void {
  for (const args of [['init'], ['add', '.'], ['commit', '-m', 'x']]) {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });
  }
}
