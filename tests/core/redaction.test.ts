import {
  RunResultSchema,
  redactRunResult,
  type RunResult,
} from '@acl/core';
import { describe, expect, test } from 'vitest';

function runWithCategoryLikeEvidence(): RunResult {
  return RunResultSchema.parse({
    runId: 'tool-run',
    taskId: 'tool-task',
    model: 'tool-model',
    modelConfiguration: { providerToken: 'tool-secret' },
    protocolVersion: 'tool-protocol',
    protocolConnectionMode: 'legacy-fallback',
    serverVersion: 'tool-server',
    selectedTools: ['tool_lookup'],
    toolArguments: [{
      tool: 'tool_lookup',
      arguments: { credential: 'tool-secret' },
      sensitiveFields: ['credential'],
    }],
    toolResults: [{
      tool: 'tool_lookup',
      arguments: { credential: 'tool-secret' },
      error: 'tool-secret failed',
      blocked: true,
      reason: 'tool-error',
      sensitiveFields: ['credential'],
    }],
    finalResponse: 'tool-secret failed',
    assertions: [{
      category: 'tool-selection',
      passed: false,
      message: 'tool-secret failed',
      actual: 'tool-secret',
    }],
    success: false,
    failureCategory: 'tool-error',
    duration: 10,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCost: 0,
    startedAt: '2026-07-26T00:00:00.000Z',
    repeatGroupId: 'tool-repeat',
    repeatIndex: 0,
  });
}

describe('run-result redaction', () => {
  test('preserves semantic and control fields while redacting evidence values', () => {
    const redacted = redactRunResult(runWithCategoryLikeEvidence(), {
      sensitiveValues: ['tool'],
    });

    expect(redacted).toMatchObject({
      runId: 'tool-run',
      taskId: 'tool-task',
      model: 'tool-model',
      protocolVersion: 'tool-protocol',
      protocolConnectionMode: 'legacy-fallback',
      serverVersion: 'tool-server',
      selectedTools: ['tool_lookup'],
      failureCategory: 'tool-error',
      repeatGroupId: 'tool-repeat',
      toolArguments: [{ tool: 'tool_lookup', arguments: { credential: '[REDACTED]' } }],
      toolResults: [{
        tool: 'tool_lookup',
        error: '[REDACTED] failed',
        blocked: true,
        reason: 'tool-error',
      }],
      assertions: [{ category: 'tool-selection', passed: false }],
    });
    expect(redacted.modelConfiguration).toEqual({ providerToken: '[REDACTED]' });
    expect(redacted.finalResponse).toBe('[REDACTED] failed');
    expect(redacted.assertions[0]?.message).toBe('[REDACTED] failed');
    expect(redacted.assertions[0]?.actual).toBe('[REDACTED]');
  });

  test('redacts final task result and error evidence', () => {
    const source = RunResultSchema.parse({
      ...runWithCategoryLikeEvidence(),
      taskEvidence: {
        taskId: 'server-task-1',
        stateTransitions: ['working', 'failed'],
        cancellationRequested: false,
        cancellationAcknowledged: false,
        finalResult: { credential: 'task-lifecycle-secret' },
        finalError: { code: -32603, message: 'task-lifecycle-secret failed' },
      },
    });

    const redacted = redactRunResult(source, { sensitiveValues: ['task-lifecycle-secret'] });

    expect(redacted.taskEvidence).toEqual({
      taskId: 'server-task-1',
      stateTransitions: ['working', 'failed'],
      cancellationRequested: false,
      cancellationAcknowledged: false,
      finalResult: { credential: '[REDACTED]' },
      finalError: { code: -32603, message: '[REDACTED] failed' },
    });
  });
});
