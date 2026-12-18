import * as fs from "fs";
import * as path from "path";
import {
  comparePart,
  formatReport,
  gate,
  validateManifest,
} from "../src/test-tools/casting-accuracy";

const [manifestPath, resultsDir] = process.argv.slice(2);
if (!manifestPath || !resultsDir) {
  console.error("usage: casting-accuracy.ts <manifest.json> <results-dir>");
  process.exit(64);
}

const validated = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
if ("errors" in validated) {
  for (const e of validated.errors) console.error(`INVALID  ${e}`);
  process.exit(2);
}
const { manifest } = validated;

const reports = manifest.parts.map((part) => {
  const file = path.join(resultsDir, part.id, "result.json");
  const result = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  return comparePart(part, result, manifest.tolerances);
});
const verdict = gate(manifest, reports);
console.log(formatReport(reports, verdict));
process.exit(verdict.measurementsOk ? 0 : 1);
