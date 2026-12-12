// Which code works a part's cost out, as this process runs it: a hash of every source file of the BOM item module (the cost engines, the
// costing service, the services that apply a cost). A saved cost records it (analysis-status.ts costedFromFingerprint); when the code
// that would work the cost out now is not the code that worked the saved one out, the saved cost is out of date and the analysis run
// applies the part's scenario again by itself, so a fix to an engine reaches every saved cost without anyone pressing Apply.
//
// A hash of the files and not a version someone keeps by hand: a change nobody remembered to number would leave saved costs of the old
// code behind. Read once, when first asked: the files of a running process do not change (a rebuild starts a new process).
// Not in it: the reference data and the rates in the database (a rate changed by a person is applied when they apply it), and npm packages.
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** The module's own code: its compiled files in a build, its sources under ts-node. Tests, type declarations and source maps are not code that costs. */
const isCode = (name: string): boolean => /\.(ts|js|json)$/.test(name) && !/\.(spec|test)\.(ts|js)$/.test(name) && !name.endsWith('.d.ts');

function codeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return codeFiles(full);
    return entry.isFile() && isCode(entry.name) ? [full] : [];
  });
}

/** The hash of the code files under `root`, by their path within it and their text (line endings normalised, as one checkout writes them on any system). */
export function codeHashOf(root: string): string {
  const hash = createHash('sha256');
  for (const file of codeFiles(root).sort()) {
    hash.update(path.relative(root, file).split(path.sep).join('/'));
    hash.update('\0');
    hash.update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

let build: string | null = null;

/** The costing code of this process (see above). */
export function costingBuildId(): string {
  build ??= codeHashOf(__dirname);
  return build;
}
