import { compareRuns } from '@acl/regression';
import { renderJson } from '@acl/report';
import { ValidationError } from '../errors.js';
import { loadRuns } from '../io.js';

export async function runCompare(baselinePath: string, currentPath: string): Promise<0 | 1> {
  const [baseline, current] = await Promise.all([
    loadRuns(baselinePath),
    loadRuns(currentPath),
  ]);
  if (
    Object.keys(baseline.thresholds).length > 0
    && Object.keys(current.thresholds).length > 0
    && JSON.stringify(baseline.thresholds) !== JSON.stringify(current.thresholds)
  ) {
    throw new ValidationError('Baseline and current artifacts configure different regression thresholds');
  }
  const thresholds = Object.keys(current.thresholds).length > 0
    ? current.thresholds
    : baseline.thresholds;
  const comparison = compareRuns(baseline.runs, current.runs, thresholds);
  process.stdout.write(`${renderJson(comparison)}\n`);
  if (comparison.breaches.length > 0) {
    for (const breach of comparison.breaches) {
      process.stderr.write(`threshold ${breach.threshold}: ${breach.message}\n`);
    }
  }
  return comparison.exitCode;
}
