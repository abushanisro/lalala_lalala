// `npm run lint` / `npm run lint:fix`: ESLint over the whole repository, as `eslint .` did, but in two processes.
//
// Typed linting builds a TypeScript program per tsconfig. The frontend (~3.9 GB) and the backend (~4.5 GB) together
// ran past Node's default heap and `eslint .` died with "JavaScript heap out of memory" (QA BUG-05). Each half fits.
// Extra arguments (e.g. --fix) are passed to both runs. The exit code is the worse of the two.
import { spawnSync } from "node:child_process";

const extra = process.argv.slice(2);
const runs = [
  [".", "--ignore-pattern", "backend/**"],
  ["backend"],
];

let exitCode = 0;
for (const target of runs) {
  const { status } = spawnSync("npx", ["eslint", ...target, ...extra], { stdio: "inherit", shell: process.platform === "win32" });
  exitCode = Math.max(exitCode, status ?? 2);
}
process.exit(exitCode);
