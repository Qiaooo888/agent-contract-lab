import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { TestTaskSchema, type TestTask } from '@acl/core';

/** Loads sorted JSON task files, validating every task and rejecting duplicate IDs. */
export async function loadTaskSuite(directory: string): Promise<TestTask[]> {
  const suiteDirectory = resolve(directory);
  const entries = await readdir(suiteDirectory, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => join(suiteDirectory, entry.name))
    .sort();
  const tasks: TestTask[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error(`Malformed task JSON in ${file}`);
      }
      throw error;
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`Task file ${file} must contain a JSON array`);
    }
    for (const value of parsed) {
      const task = TestTaskSchema.parse(value);
      if (seen.has(task.id)) {
        throw new Error(`Duplicate benchmark task id ${JSON.stringify(task.id)}`);
      }
      seen.add(task.id);
      tasks.push(task);
    }
  }
  return tasks;
}
