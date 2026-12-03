import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

if (!process.versions.bun) {
  console.error("Run the coverage gate with Bun: bun scripts/check-coverage.mjs");
  process.exit(1);
}

const dir = join(process.cwd(), "coverage");
rmSync(dir, { recursive: true, force: true });
const output = execFileSync(process.execPath, ["test", "--coverage", "--coverage-reporter=lcov", "--coverage-dir=coverage"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
process.stdout.write(output);

const lcov = readFileSync(join(dir, "lcov.info"), "utf8");
const totals = { lines: [0, 0], functions: [0, 0] };
for (const block of lcov.split("end_of_record")) {
  for (const line of block.split("\n")) {
    if (line.startsWith("LF:")) totals.lines[1] += Number(line.slice(3));
    if (line.startsWith("LH:")) totals.lines[0] += Number(line.slice(3));
    if (line.startsWith("FNF:")) totals.functions[1] += Number(line.slice(4));
    if (line.startsWith("FNH:")) totals.functions[0] += Number(line.slice(4));
  }
}

const lines = totals.lines[1] ? (totals.lines[0] / totals.lines[1]) * 100 : 0;
const functions = totals.functions[1] ? (totals.functions[0] / totals.functions[1]) * 100 : 0;
console.log(`Coverage: lines ${lines.toFixed(2)}%, functions ${functions.toFixed(2)}%`);
if (lines !== 100 || functions !== 100) {
  console.error("Coverage gate failed. Required 100% for lines and functions.");
  process.exit(1);
}
