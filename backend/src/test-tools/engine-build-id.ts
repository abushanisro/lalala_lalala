import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const IMPORT =
  /^\s*(?:import|export)\s+(?!type\b)(?:[^;]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm;

function resolveImport(from: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function engineClosure(rootFile: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file) || file.endsWith('.generated.ts')) return;
    seen.add(file);
    if (!file.endsWith('.ts')) return;
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(IMPORT)) {
      const next = resolveImport(file, m[1]!);
      if (next) visit(next);
    }
  };
  visit(path.resolve(rootFile));
  return [...seen].sort();
}

export interface EngineBuild {
  codeHash: string;
  files: number;
}

export function computeEngineBuild(rootFile: string, repoRoot: string): EngineBuild {
  const files = engineClosure(rootFile);
  const hash = createHash('sha256');
  for (const f of files) {
    hash.update(`${path.relative(repoRoot, f).split(path.sep).join('/')}\n`);
    hash.update(`${fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')}\n`);
  }
  return { codeHash: hash.digest('hex').slice(0, 24), files: files.length };
}
