import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { codeHashOf, costingBuildId } from './costing-build';

// The identifier a saved cost records of the code that worked it out (costing-build.ts).
describe('codeHashOf: the code under a folder', () => {
  let root: string;
  const write = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'costing-build-'));
    write('engine.ts', 'export const rate = 1;\n');
    write('costing/turning.ts', 'export const feed = 2;\n');
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('is the same for the same code, and another for one changed line, a new file or a renamed one', () => {
    const before = codeHashOf(root);
    expect(codeHashOf(root)).toBe(before);
    write('costing/turning.ts', 'export const feed = 3;\n');
    const changed = codeHashOf(root);
    expect(changed).not.toBe(before);
    write('costing/milling.ts', 'export const feed = 2;\n');
    const added = codeHashOf(root);
    expect(added).not.toBe(changed);
    fs.renameSync(path.join(root, 'costing/milling.ts'), path.join(root, 'costing/boring.ts'));
    expect(codeHashOf(root)).not.toBe(added);
  });

  it('does not change with a test, a type declaration, a source map or the line endings of a checkout', () => {
    const before = codeHashOf(root);
    write('engine.spec.ts', 'it("x", () => {});\n');
    write('engine.d.ts', 'export declare const rate: number;\n');
    write('engine.js.map', '{}');
    write('engine.ts', 'export const rate = 1;\r\n');
    expect(codeHashOf(root)).toBe(before);
  });
});

describe('costingBuildId', () => {
  it('names this process\'s costing code, the same each time it is asked', () => {
    expect(costingBuildId()).toMatch(/^[0-9a-f]{16}$/);
    expect(costingBuildId()).toBe(costingBuildId());
  });
});
