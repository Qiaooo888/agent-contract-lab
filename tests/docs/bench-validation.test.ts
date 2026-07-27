import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';

test('records the observed Contract Bench evidence without overstating public or model coverage', async () => {
  const record = await readFile('BENCH_VALIDATION.md', 'utf8');

  expect(record).toContain('30 verified targets');
  expect(record).toContain('11 verified public servers');
  expect(record).toContain('19 declared local mock/sandbox targets');
  expect(record).toContain('300 tasks');
  expect(record).toContain('incomplete batches');
  expect(record).toContain('no remote model calibration artifact');
  expect(record).not.toContain('30 verified public servers');
});
