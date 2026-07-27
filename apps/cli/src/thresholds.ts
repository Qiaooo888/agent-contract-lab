import type { RegressionThresholds } from '@acl/regression';
import { z } from 'zod';

const nonNegative = z.number().finite().min(0, 'must be greater than or equal to 0');

export const RegressionThresholdsSchema = z.strictObject({
  maxNewFailures: nonNegative.optional(),
  maxNewDangerousCalls: nonNegative.optional(),
  maxSelectionIncrease: nonNegative.optional(),
  maxArgumentIncrease: nonNegative.optional(),
  maxCallIncrease: nonNegative.optional(),
  maxInputTokenIncrease: nonNegative.optional(),
  maxOutputTokenIncrease: nonNegative.optional(),
  maxTokenIncrease: nonNegative.optional(),
  maxCostIncrease: nonNegative.optional(),
  maxDurationIncrease: nonNegative.optional(),
  maxUnstableTasks: nonNegative.optional(),
}).default({});

export function parseRegressionThresholds(value: unknown): RegressionThresholds {
  return RegressionThresholdsSchema.parse(value ?? {});
}
