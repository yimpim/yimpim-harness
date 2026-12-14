#!/usr/bin/env node
// How often each pinned-look check failed in the general code review, from the local log (needs a build: npm run build).
//   node scripts/ui-bank/pin-report.mjs [log-file]
import { pinCheckReport, pinLogFile } from "../../dist/uiBankCheck.js";
const file = process.argv[2] ?? pinLogFile();
const r = pinCheckReport(file);
console.log(`${r.reviews} logged review${r.reviews === 1 ? "" : "s"} in ${file}`);
for (const [id, v] of Object.entries(r.checks).sort((a, b) => b[1].rate - a[1].rate)) console.log(`  ${id.padEnd(18)} failed ${String(v.failed).padStart(3)}  (${(v.rate * 100).toFixed(0)}%)`);
if (r.reviews < 30) console.log("Too few reviews to decide anything yet: wait for at least 30 and read the failures by hand first.");
