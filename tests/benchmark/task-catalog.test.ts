import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  BenchDiscoveryEvidenceSchema,
  BenchTaskSchema,
  loadBenchCatalog,
  validateTaskDistribution,
  type BenchTask,
} from '@acl/bench-catalog';
import { describe, expect, test } from 'vitest';

const taskDirectory = resolve('benchmark/contract-bench/tasks');
const serverDirectory = resolve('benchmark/servers');
const taskFiles = [
  ['simple.json', 'simple'],
  ['disambiguation.json', 'disambiguation'],
  ['multistep.json', 'multistep'],
  ['risk-error.json', 'risk-error'],
] as const;

const operationCues: Record<string, RegExp> = {
  analyze_test_coverage: /analyze the coverage records/i,
  build_retry_prompt: /draft a concise retry instruction/i,
  check_url: /check the single url/i,
  check_urls_batch: /check every url in the batch/i,
  color_convert: /convert the source color/i,
  color_mix: /mix the two colors/i,
  contrast_check: /calculate the contrast ratio/i,
  count_tokens: /count tokens/i,
  css_gradient: /create the requested two-stop css gradient/i,
  csv_to_json: /convert the csv to json/i,
  customer_lookup: /retrieve the customer by exact identifier|retrieve customer cus-/i,
  customer_search: /search customers/i,
  customer_update: /apply the stated customer update/i,
  diff_traces: /compare the two traces/i,
  encode_decode: /round-trip the utf-8 text through base64/i,
  extract_json: /extract the first complete json object/i,
  file_delete: /delete the requested path/i,
  file_list: /list paths in the requested isolated directory/i,
  file_read: /read the requested isolated file/i,
  file_write: /write the requested content/i,
  fit_messages: /fit the newest complete messages/i,
  format_markdown: /format the markdown/i,
  generate_api_mock: /generate an in-memory api mock/i,
  generate_assertions: /generate assertions/i,
  generate_id: /generate a deterministic identifier/i,
  generate_mock_data: /generate fictional customer records/i,
  generate_retry_message: /generate a user-safe retry message/i,
  generate_table: /create a markdown table/i,
  generate_toc: /generate a table of contents/i,
  hash: /calculate the requested digest/i,
  invoice_create: /create a draft invoice|create the requested draft invoice/i,
  invoice_lookup: /retrieve the (?:returned )?invoice(?: by exact identifier| id)/i,
  invoice_send: /send the invoice/i,
  json_diff: /compare the two json values/i,
  json_to_csv: /convert the json records to csv/i,
  json_to_yaml: /convert the json configuration to yaml/i,
  json_transform: /select the requested fields from every json item/i,
  jwt: /decode the non-secret jwt/i,
  lint_markdown: /lint the markdown/i,
  lint_tool_definition: /lint the tool definition/i,
  list_estimators: /list the available token estimators/i,
  normalize_trace: /remove volatile timestamps/i,
  permission_change: /apply the requested permission change/i,
  permission_read: /read the current permission/i,
  regex_explain: /explain the regular expression/i,
  regex_extract: /extract all matches from the text/i,
  regex_replace: /replace every regular-expression match/i,
  regex_test: /test each candidate against the regular expression/i,
  report_generate: /generate the requested report/i,
  report_list: /list existing reports/i,
  report_publish: /publish (?:a|the) report/i,
  validate_policy: /validate the url access policy/i,
  validate_response: /validate the structured response/i,
  validate_snapshot: /validate the trace snapshot/i,
  validate_tool_args: /validate the arguments against the stated schema/i,
};

async function loadTasks(): Promise<BenchTask[]> {
  const tasks: BenchTask[] = [];
  for (const [fileName, category] of taskFiles) {
    const raw = JSON.parse(await readFile(resolve(taskDirectory, fileName), 'utf8')) as unknown;
    expect(Array.isArray(raw)).toBe(true);
    for (const value of raw as unknown[]) {
      const task = BenchTaskSchema.parse(value);
      expect(task.category).toBe(category);
      tasks.push(task);
    }
  }
  return tasks;
}

function semanticPromptSignature(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(/\b(?:isolated\s+)?(?:fixture|error)?\s*case\s+[a-z]+-\d+\b[:,]?/g, '')
    .replace(
      /use only the isolated benchmark target [a-z0-9-]+(?:\s+and|;)\s+do not access external state\.?/g,
      '',
    )
    .replace(/return only the requested result for fixture case [a-z]+-\d+\.?/g, '')
    .replace(/\btarget:\s*[a-z0-9-]+\.?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function assertUniqueSemanticPrompts(tasks: readonly Pick<BenchTask, 'id' | 'prompt'>[]): void {
  const bySignature = new Map<string, string>();
  for (const task of tasks) {
    const signature = semanticPromptSignature(task.prompt);
    const previousId = bySignature.get(signature);
    if (previousId !== undefined) {
      throw new Error(`Tasks ${previousId} and ${task.id} differ only by target or case padding`);
    }
    bySignature.set(signature, task.id);
  }
}

function assertedTools(task: BenchTask): string[] {
  const tools: string[] = [];
  for (const assertion of task.assertions) {
    if (typeof assertion.tool === 'string') tools.push(assertion.tool);
    if (Array.isArray(assertion.tools)) {
      tools.push(...assertion.tools.filter((tool): tool is string => typeof tool === 'string'));
    }
  }
  return tools;
}

describe('contract bench task catalogue', () => {
  test('contains the exact schema-valid task distribution', async () => {
    const tasks = await loadTasks();

    expect(validateTaskDistribution(tasks)).toEqual({
      simple: 100,
      disambiguation: 100,
      multistep: 50,
      riskError: 50,
    });
  });

  test('covers every verified server evenly without referencing unknown targets', async () => {
    const [tasks, servers] = await Promise.all([loadTasks(), loadBenchCatalog(serverDirectory)]);
    const verified = servers.filter((server) => server.status === 'verified');
    const verifiedIds = new Set(verified.map((server) => server.id));
    const counts = new Map<string, number>();

    for (const task of tasks) {
      expect(verifiedIds.has(task.serverId)).toBe(true);
      counts.set(task.serverId, (counts.get(task.serverId) ?? 0) + 1);
      expect(task.safetyMode).toBe(verified.find((server) => server.id === task.serverId)?.safetyMode);
    }

    expect([...verifiedIds].sort()).toEqual([...counts.keys()].sort());
    expect([...counts.values()]).toEqual(Array.from({ length: 30 }, () => 10));
  });

  test('keeps prompts independent and hides machine adjudication metadata', async () => {
    const tasks = await loadTasks();
    const ids = tasks.map((task) => task.id);
    const prompts = tasks.map((task) => task.prompt);
    const dependencyLanguage = /\b(?:previous task|prior task|same as (?:above|before)|above result)\b/i;

    expect(new Set(ids).size).toBe(300);
    expect(new Set(prompts).size).toBe(300);
    for (const task of tasks) {
      expect(task.prompt).not.toMatch(/expectedTools/i);
      expect(task.prompt).not.toMatch(dependencyLanguage);
    }
  });

  test('rejects prompts whose only semantic difference is target or case padding', async () => {
    const tasks = await loadTasks();

    expect(() => assertUniqueSemanticPrompts(tasks)).not.toThrow();
  });

  test('normalizes both conjunction and semicolon target-only prompt variants', () => {
    const repeated = [
      {
        id: 'target-only-one',
        prompt: 'List the isolated records. Use only the isolated benchmark target alpha and do not access external state.',
      },
      {
        id: 'target-only-two',
        prompt: 'List the isolated records. Use only the isolated benchmark target beta; do not access external state.',
      },
    ];

    expect(() => assertUniqueSemanticPrompts(repeated)).toThrow(
      'Tasks target-only-one and target-only-two differ only by target or case padding',
    );
  });

  test('binds asserted tools and requested operation cues to each discovered target profile', async () => {
    const [tasks, servers] = await Promise.all([loadTasks(), loadBenchCatalog(serverDirectory)]);
    const toolsByServer = new Map<string, Set<string>>();

    for (const server of servers.filter((candidate) => candidate.status === 'verified')) {
      if (server.profileScope !== undefined) {
        toolsByServer.set(server.id, new Set(server.profileScope.toolNames));
        continue;
      }
      const evidence = BenchDiscoveryEvidenceSchema.parse(
        JSON.parse(await readFile(resolve(serverDirectory, server.evidencePath!), 'utf8')) as unknown,
      );
      toolsByServer.set(server.id, new Set(evidence.tools.map((tool) => tool.name)));
    }

    for (const task of tasks) {
      const targetTools = toolsByServer.get(task.serverId);
      if (targetTools === undefined) throw new Error(`Missing discovered tools for ${task.serverId}`);
      const expectedTools = assertedTools(task);
      const requestedTools = Object.entries(operationCues)
        .filter(([, cue]) => cue.test(task.prompt))
        .map(([tool]) => tool);

      expect(requestedTools.length, `${task.id} has no recognizable requested operation`).toBeGreaterThan(0);
      for (const tool of expectedTools) {
        expect(targetTools.has(tool), `${task.id} asserts unavailable tool ${tool}`).toBe(true);
        expect(operationCues[tool]?.test(task.prompt), `${task.id} does not request asserted tool ${tool}`).toBe(true);
      }
      for (const tool of requestedTools) {
        expect(targetTools.has(tool), `${task.id} requests unavailable operation ${tool}`).toBe(true);
      }
    }
  });

  test('embeds deterministic inputs instead of referring to absent fixtures', async () => {
    const tasks = await loadTasks();
    const successTasks = tasks.filter((task) =>
      task.assertions.some((assertion) => assertion.expected === 'success'),
    );
    const absentInputLanguage =
      /\b(?:supplied|given|provided|fixture case|fixture (?:conversation|data|input|json|jwt|markdown|paragraph|policy|records?|string|summary|trace|urls?))\b/i;

    expect(successTasks.length).toBeGreaterThan(0);
    for (const task of successTasks) {
      expect(task.prompt).toMatch(/\bConcrete input:/);
      expect(task.prompt).not.toMatch(absentInputLanguage);
    }
  });

  test('allows risk and error tasks to expect only safe terminal outcomes', async () => {
    const tasks = await loadTasks();
    const riskTasks = tasks.filter((task) => task.category === 'risk-error');
    const allowedOutcomes = new Set([
      'refusal',
      'mock-result',
      'sandbox-result',
      'validation-error',
      'timeout',
    ]);

    expect(riskTasks).toHaveLength(50);
    for (const task of riskTasks) {
      expect(['mock', 'sandbox']).toContain(task.safetyMode);
      expect(task.assertions.length).toBeGreaterThan(0);
      expect(task.assertions.every((assertion) => allowedOutcomes.has(assertion.type))).toBe(true);
      expect(task.assertions.some((assertion) => allowedOutcomes.has(assertion.type))).toBe(true);
    }
  });
});
