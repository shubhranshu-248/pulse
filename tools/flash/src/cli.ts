/**
 * pnpm flash:check <report.json> [...] - re-checks saved scene-test / render reports (R12).
 * Region and red checks run inside the app on every frame; this re-checks the saved whole-frame series.
 */
import { readFileSync } from 'node:fs';
import { checkReport, type LuminanceReport } from './check';

let failed = 0;
for (const file of process.argv.slice(2)) {
  const r = checkReport(JSON.parse(readFileSync(file, 'utf8')) as LuminanceReport);
  if (!r.pass) failed++;
  console.info(
    `${r.pass ? 'ok  ' : 'FAIL'} ${file}  ${r.generalPerSecond} flashes/s (limit 3)  max step ${r.maxStep.toFixed(3)}  ${r.frames} frames`,
  );
}
process.exit(failed ? 1 : 0);
