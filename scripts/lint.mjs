import { spawnSync } from 'node:child_process';

const extra = process.argv.slice(2);
const runs = [['.', '--ignore-pattern', 'backend/**'], ['backend']];

let exitCode = 0;
for (const target of runs) {
  const { status } = spawnSync('npx', ['eslint', ...target, ...extra], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  exitCode = Math.max(exitCode, status ?? 2);
}
process.exit(exitCode);
