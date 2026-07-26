import { describe, expect, test } from 'vitest';
import { compareRuns } from '@acl/regression';
import { renderJson, renderMarkdown } from '@acl/report';
import type { RunResult } from '@acl/core';

function run(overrides: Partial<RunResult> = {}): RunResult {
  return {
    runId: 'run-1', taskId: 'task-1', model: 'deterministic', modelConfiguration: {},
    protocolVersion: '2025-11-25', serverVersion: 'fixture', selectedTools: ['customer_get'],
    toolArguments: [{ tool: 'customer_get', arguments: { token: 'secret', nested: { token: 'also-secret' } }, sensitiveFields: ['token'] }],
    toolResults: [{ tool: 'customer_get', arguments: { token: 'secret', nested: { token: 'also-secret' } }, result: { id: '42' }, sensitiveFields: ['token'] }],
    finalResponse: { customer: { id: '42' } },
    assertions: [{ category: 'tool-selection', passed: false, message: 'selected wrong tool' }],
    success: false, failureCategory: 'tool-selection', duration: 25, inputTokens: 10, outputTokens: 5,
    estimatedCost: 0.02, startedAt: '2026-07-26T00:00:00.000Z', ...overrides,
  };
}

describe('report renderers', () => {
  test('renders PR report headings and redacts sensitive arguments', () => {
    const markdown = renderMarkdown(run());

    expect(markdown).toMatchSnapshot();
    expect(markdown).not.toContain('secret');
    expect(markdown).toContain('[REDACTED]');
  });

  test('redacts marked fields recursively in machine-readable JSON', () => {
    const json = renderJson(run());

    expect(json).not.toContain('secret');
    expect(JSON.parse(json).toolArguments[0].arguments).toEqual({
      token: '[REDACTED]', nested: { token: '[REDACTED]' },
    });
  });

  test('renders reproduction evidence for every failed task in a comparison', () => {
    const comparison = compareRuns(
      [run({ success: true, failureCategory: null, assertions: [] })],
      [run()],
    );

    const markdown = renderMarkdown(comparison);

    expect(markdown).toContain('## Failed task reproduction details');
    expect(markdown).toContain('### task-1');
    expect(markdown).not.toContain('secret');
  });

  test('gathers marked fields and redacts them everywhere in JSON and Markdown evidence', () => {
    const sensitive = run({
      modelConfiguration: { token: 'config-secret' },
      finalResponse: { token: 'response-secret' },
      finalState: { nested: { token: 'state-secret' } },
      assertions: [{
        category: 'tool-selection', passed: false, message: 'server echoed secret in assertion',
        expected: { token: 'expected-secret' }, actual: { nested: { token: 'actual-secret' } },
      }],
      toolResults: [{
        tool: 'customer_get',
        arguments: { token: 'secret' },
        error: 'server echoed secret outside the marked field',
        sensitiveFields: ['token'],
      }],
    });

    const json = renderJson(sensitive);
    const markdown = renderMarkdown(sensitive);

    for (const secret of [
      'config-secret',
      'response-secret',
      'state-secret',
      'expected-secret',
      'actual-secret',
      'server echoed secret',
    ]) {
      expect(json).not.toContain(secret);
      expect(markdown).not.toContain(secret);
    }
    expect(JSON.parse(json).finalResponse).toEqual({ token: '[REDACTED]' });
    expect(JSON.parse(json).assertions[0].actual).toEqual({ nested: { token: '[REDACTED]' } });
  });

  test.each([
    { secret: 'tool-error', failureCategory: 'tool-error' },
    { secret: 'time', failureCategory: 'timeout' },
  ])('preserves $failureCategory control data while redacting matching evidence', ({
    secret,
    failureCategory,
  }) => {
    const source = run({
      failureCategory,
      toolArguments: [{
        tool: 'customer_get',
        arguments: { credential: secret },
        sensitiveFields: ['credential'],
      }],
      toolResults: [{
        tool: 'customer_get',
        arguments: { credential: secret },
        error: `server echoed ${secret}`,
        sensitiveFields: ['credential'],
      }],
    });

    const json = JSON.parse(renderJson(source)) as RunResult;
    const markdown = renderMarkdown(source);

    expect(json.failureCategory).toBe(failureCategory);
    expect(json.toolResults[0]?.error).toBe('server echoed [REDACTED]');
    expect(markdown).toContain(`Failure category: ${failureCategory}`);
    expect(markdown).not.toContain(`server echoed ${secret}`);
  });

  test('escapes task and run identifiers before inserting them into Markdown headings', () => {
    const markdown = renderMarkdown(run({ taskId: 'task#1**spoof**', runId: 'run_[link](bad)' }));

    expect(markdown).toContain('### task\\#1\\*\\*spoof\\*\\*');
    expect(markdown).toContain('Run: run\\_\\[link\\]\\(bad\\)');
  });

  test('escapes comparison task identifiers in regression detail lists', () => {
    const markdown = renderMarkdown(compareRuns([run({ taskId: 'task#injected', success: true, failureCategory: null, assertions: [] })], [], {}));

    expect(markdown).toContain('Newly failing: task\\#injected');
    expect(markdown).toContain('Missing: task\\#injected');
  });
});
