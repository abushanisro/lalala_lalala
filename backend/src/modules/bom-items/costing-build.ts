import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const isCode = (name: string): boolean =>
  /\.(ts|js|json)$/.test(name) &&
  !/\.(spec|test)\.(ts|js)$/.test(name) &&
  !name.endsWith('.d.ts');

function codeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return codeFiles(full);
    return entry.isFile() && isCode(entry.name) ? [full] : [];
  });
}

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

export function costingBuildId(): string {
  build ??= codeHashOf(__dirname);
  return build;
}
