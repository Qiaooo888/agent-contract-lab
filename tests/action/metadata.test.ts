import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { describe, expect, test } from 'vitest';

interface ActionMetadata {
  inputs: Record<string, {
    default?: string;
    description: string;
    required: boolean;
  }>;
  outputs: Record<string, {
    description: string;
    value: string;
  }>;
  runs: {
    using: string;
    steps: Array<{
      env?: Record<string, string>;
      id?: string;
      run?: string;
      shell?: string;
    }>;
  };
}

interface ExampleWorkflow {
  permissions: Record<string, string>;
  jobs: Record<string, {
    steps: Array<{
      id?: string;
      uses?: string;
      with?: Record<string, string>;
    }>;
  }>;
}

const actionPath = '.github/actions/agent-contract-lab/action.yml';
const workflowPath = '.github/workflows/agent-contract-lab-example.yml';

async function readYaml<T>(path: string): Promise<T> {
  return parse(await readFile(path, 'utf8')) as T;
}

describe('Agent Contract Lab Action metadata', () => {
  test('rejects confirmation safety and exposes redacted result outputs', async () => {
    const action = await readYaml<ActionMetadata>(actionPath);

    expect(action.inputs['safety-mode'].default).toBe('dry-run');
    expect(action.inputs['safety-mode'].description).toContain('require-confirmation is rejected');
    expect(action.outputs['artifact-path'].description).toContain('redacted');
    expect(action.runs.using).toBe('composite');
  });

  test('publishes the complete stable input and output contract', async () => {
    const action = await readYaml<ActionMetadata>(actionPath);

    expect(Object.keys(action.inputs)).toEqual([
      'mode',
      'config',
      'suite',
      'baseline',
      'current',
      'safety-mode',
      'static-only',
      'fail-on',
    ]);
    expect(action.inputs.mode.default).toBe('inspect');
    expect(action.inputs['static-only'].default).toBe('false');
    expect(Object.keys(action.outputs)).toEqual([
      'exit-code',
      'report-path',
      'artifact-path',
    ]);
    expect(action.outputs['exit-code'].value).toBe('${{ steps.run.outputs.exit-code }}');
    expect(action.outputs['report-path'].value).toBe('${{ steps.run.outputs.report-path }}');
    expect(action.outputs['artifact-path'].value).toBe('${{ steps.run.outputs.artifact-path }}');
  });

  test('keeps expressions out of shell source and separates Action and caller paths', async () => {
    const action = await readYaml<ActionMetadata>(actionPath);
    const step = action.runs.steps.find((candidate) => candidate.id === 'run');

    expect(step?.shell).toBe('bash');
    expect(step?.env).toMatchObject({
      ACTION_PATH: '${{ github.action_path }}',
      CALLER_WORKSPACE: '${{ github.workspace }}',
      INPUT_MODE: '${{ inputs.mode }}',
      INPUT_CONFIG: '${{ inputs.config }}',
      INPUT_SUITE: '${{ inputs.suite }}',
      INPUT_BASELINE: '${{ inputs.baseline }}',
      INPUT_CURRENT: '${{ inputs.current }}',
    });
    expect(step?.run).not.toContain('${{ inputs.');
    expect(step?.run).toContain('ACTION_ROOT=');
    expect(step?.run).toContain('cd "$CALLER_WORKSPACE"');
    expect(step?.run).toContain('node "$ACTION_ROOT/apps/cli/dist/index.js"');
    expect(step?.run).toContain('corepack pnpm install --frozen-lockfile &&');
    expect(step?.run).toContain('--automation');
    expect(step?.run).toContain('"$GITHUB_STEP_SUMMARY"');
  });

  test('fails closed to the supported modes and non-interactive safety values', async () => {
    const action = await readYaml<ActionMetadata>(actionPath);
    const script = action.runs.steps.find((candidate) => candidate.id === 'run')?.run ?? '';

    for (const mode of ['inspect', 'test', 'compare']) {
      expect(script).toContain(mode);
    }
    for (const safety of ['dry-run', 'mock', 'sandbox', 'deny']) {
      expect(script).toContain(safety);
    }
    expect(script).toContain('require-confirmation');
    expect(script).toContain('static-only requires mode=inspect');
    expect(script).toContain('exit "$cli_exit"');
  });
});

describe('credential-free example workflow', () => {
  test('runs the good fixture in static-only mode with least privilege', async () => {
    const source = await readFile(workflowPath, 'utf8');
    const workflow = parse(source) as ExampleWorkflow;
    const job = workflow.jobs['agent-contract-lab'];
    const checkoutStep = job.steps.find((step) => step.uses === 'actions/checkout@v4');
    const actionStep = job.steps.find((step) => step.id === 'acl');
    const uploadStep = job.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));

    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(checkoutStep?.with?.['persist-credentials']).toBe('false');
    expect(actionStep?.uses).toBe('./.github/actions/agent-contract-lab');
    expect(actionStep?.with).toMatchObject({
      mode: 'inspect',
      config: 'fixtures/good-server/stdio.json',
      'static-only': 'true',
      'safety-mode': 'dry-run',
    });
    expect(uploadStep?.with?.path).toBe('${{ steps.acl.outputs.artifact-path }}');
    expect(source).not.toContain('${{ secrets.');
    expect(source).not.toContain('token:');
  });
});
