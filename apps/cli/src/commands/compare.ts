import { compareRuns, type RegressionThresholds } from '@acl/regression';
import { renderJson } from '@acl/report';
import { ValidationError } from '../errors.js';
import { loadRuns } from '../io.js';

function sameThresholds(
  left: RegressionThresholds,
  right: RegressionThresholds,
): boolean {
  const leftKeys = (Object.keys(left) as Array<keyof RegressionThresholds>).sort();
  const rightKeys = (Object.keys(right) as Array<keyof RegressionThresholds>).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key]);
}

export async function runCompare(baselinePath: string, currentPath: string): Promise<0 | 1> {
  const [baseline, current] = await Promise.all([
    loadRuns(baselinePath),
    loadRuns(currentPath),
  ]);
  if (
    Object.keys(baseline.thresholds).length > 0
    && Object.keys(current.thresholds).length > 0
    && !sameThresholds(baseline.thresholds, current.thresholds)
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
