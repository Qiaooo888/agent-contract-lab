#!/usr/bin/env node
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { runBaseline } from './commands/baseline.js';
import {
  createOpenAiCompatibleBenchOperation,
  runBench,
  runBenchModel,
  validateBenchModelRunOptions,
  verifyBench,
} from './commands/bench.js';
import { runBenchReport } from './commands/bench-report.js';
import { runCompare, type CompareFormat } from './commands/compare.js';
import {
  runInspect,
  type FailOnSeverity,
  type FindingSeverity,
  type InspectFormat,
} from './commands/inspect.js';
import { runInit } from './commands/init.js';
import { runProbe } from './commands/probe.js';
import { runReport, type ReportFormat } from './commands/report.js';
import { runTest } from './commands/test.js';
import {
  runTaskCancel,
  runTaskInput,
  runTaskInspect,
  runTaskStart,
  runTaskWait,
  writeTaskErrorEvidence,
  type TaskOperation,
  type TaskServerSelection,
} from './commands/tasks.js';
import { loadProjectConfig } from './config.js';
import { ValidationError, errorMessage, redactError } from './errors.js';
import { loadServerConfig } from './io.js';

const examples = {
  init: 'Examples:\n  acl init fixtures/good-server/stdio.json --output .',
  inspect: 'Examples:\n  acl inspect fixtures/adversarial-server/stdio.json --format json\n  acl inspect fixtures/good-server/stdio.json --format markdown --fail-on high',
  test: 'Examples:\n  acl test fixtures/good-server/stdio.json --suite benchmark/tasks\n  acl test --config acl.config.json --tag simple',
  baseline: 'Examples:\n  acl baseline artifacts/latest-run.json --config acl.config.json --output artifacts/baselines/local.json',
  compare: 'Examples:\n  acl compare benchmark/baselines/adversarial.json benchmark/baselines/good.json',
  report: 'Examples:\n  acl report artifacts/latest-run.json --format json\n  acl report artifacts/latest-run.json --format markdown',
  bench: 'Examples:\n  acl bench verify benchmark/servers\n  acl bench run benchmark/servers --batch calibration\n  acl bench model-run benchmark/servers --batch calibration --model benchmark/contract-bench/model/qwen.local.json\n  acl bench report artifacts/contract-bench',
};

function reportFormat(value: string): ReportFormat {
  if (value !== 'json' && value !== 'markdown') {
    throw new InvalidArgumentError('format must be "json" or "markdown"');
  }
  return value;
}

function inspectFormat(value: string): InspectFormat {
  if (value !== 'json' && value !== 'markdown') {
    throw new InvalidArgumentError('format must be "json" or "markdown"');
  }
  return value;
}

function findingSeverity(value: string): FindingSeverity {
  if (value !== 'info' && value !== 'low' && value !== 'medium' && value !== 'high') {
    throw new InvalidArgumentError('severity must be "info", "low", "medium", or "high"');
  }
  return value;
}

function failOnSeverity(value: string): FailOnSeverity {
  if (value === 'none') return value;
  return findingSeverity(value);
}

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError('value must be a positive integer');
  }
  return parsed;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function createProgram(setExitCode: (code: number) => void): Command {
  const program = new Command();
  program
    .name('acl')
    .description('Inspect and benchmark MCP tool contracts locally.')
    .version('0.1.0')
    .showHelpAfterError()
    .addHelpText('after', `
Command syntax:
  acl init <server-config> --output <directory>
  acl inspect <server-config>
  acl probe <server-config>
  acl test [<server-config>] [--config <project-config>] [--suite <directory>]
  acl baseline <run-result> --config <project-config> --output <path>
  acl compare <baseline> <current>
  acl report <run-result> --format <json|markdown>
  acl task <start|inspect|input|cancel|wait>
  acl bench verify <catalog>\n  acl bench run <catalog> --batch <id>\n  acl bench report <artifact-directory>
  acl bench model-run <catalog> --batch <id> --model <path>

Exit codes: 0 success, 1 threshold breach, 2 invalid input, 3 runtime failure

Local fixture examples:
  acl inspect fixtures/adversarial-server/stdio.json
  acl test fixtures/good-server/stdio.json --suite benchmark/tasks
`);

  program.command('init')
    .description('Discover a server catalog and create safe local project templates.')
    .argument('<server-config>', 'path to a local JSON server configuration')
    .requiredOption('--output <directory>', 'directory for generated project templates')
    .option('--force', 'replace non-empty generated target files')
    .addHelpText('after', `\n${examples.init}\n`)
    .action(async (configPath: string, options: { output: string; force?: boolean }) => {
      setExitCode(await runInit(configPath, options.output, options.force ?? false));
    });

  program.command('inspect')
    .description('Inspect normalized tool contracts from a configured MCP server.')
    .argument('<server-config>', 'path to a local JSON server configuration')
    .option('--format <format>', 'output format: json or markdown', inspectFormat, 'json')
    .option('--min-severity <severity>', 'minimum emitted severity', findingSeverity, 'info')
    .option('--fail-on <severity>', 'exit one at severity: high, medium, low, info, or none', failOnSeverity, 'none')
    .option('--json-output <path>', 'persist the same redacted findings as a JSON artifact')
    .addHelpText('after', `\n${examples.inspect}\n`)
    .action(async (configPath: string, options: {
      format: InspectFormat;
      minSeverity: FindingSeverity;
      failOn: FailOnSeverity;
      jsonOutput?: string;
    }) => {
      setExitCode(await runInspect(configPath, options));
    });

  program.command('probe')
    .description('Record negotiated protocol, Tasks advertisement, and tool-list evidence without invoking tools.')
    .argument('<server-config>', 'path to a local JSON server configuration')
    .action(async (configPath: string) => {
      setExitCode(await runProbe(configPath));
    });

  program.command('test')
    .description('Run a benchmark task suite against a configured MCP server.')
    .argument('[server-config]', 'path to a local JSON server configuration')
    .option('--config <path>', 'validated ACL project configuration')
    .option('--suite <directory>', 'directory containing declarative JSON tasks')
    .option('--id <id>', 'run only a task id; repeatable', collect, [])
    .option('--tag <tag>', 'run only tasks containing a tag; repeatable', collect, [])
    .option('--repeat <count>', 'repeat each selected task', positiveInteger)
    .option('--continue-on-error', 'continue after a runtime task failure')
    .option('--automation', 'apply non-interactive safety validation')
    .addHelpText('after', `\n${examples.test}\n`)
    .action(async (configPath: string | undefined, options: {
      config?: string;
      suite?: string;
      id: string[];
      tag: string[];
      repeat?: number;
      continueOnError?: boolean;
      automation?: boolean;
    }) => {
      setExitCode(await runTest(configPath, options.suite, {
        projectConfigPath: options.config,
        ids: options.id,
        tags: options.tag,
        repeat: options.repeat,
        continueOnError: options.continueOnError,
        automation: options.automation,
      }));
    });

  program.command('baseline')
    .description('Create an immutable validated baseline from a redacted run artifact.')
    .argument('<run-result>', 'redacted run result JSON file')
    .requiredOption('--config <path>', 'validated ACL project configuration')
    .requiredOption('--output <path>', 'baseline artifact output path')
    .option('--overwrite', 'replace an existing baseline explicitly')
    .addHelpText('after', `\n${examples.baseline}\n`)
    .action(async (runPath: string, options: { config: string; output: string; overwrite?: boolean }) => {
      setExitCode(await runBaseline(runPath, options.config, options.output, options.overwrite ?? false));
    });

  program.command('compare')
    .description('Compare persisted baseline and current run artifacts.')
    .argument('<baseline>', 'baseline run JSON file')
    .argument('<current>', 'current run JSON file')
    .option('--format <format>', 'output format: json or markdown', reportFormat, 'json')
    .option('--json-output <path>', 'persist the same comparison as a JSON artifact')
    .addHelpText('after', `\n${examples.compare}\n`)
    .action(async (baseline: string, current: string, options: { format: CompareFormat; jsonOutput?: string }) => {
      setExitCode(await runCompare(baseline, current, options.format, options.jsonOutput));
    });

  program.command('report')
    .description('Render persisted run results as JSON or GitHub-ready Markdown.')
    .argument('<run-result>', 'run result JSON file')
    .requiredOption('--format <format>', 'output format: json or markdown', reportFormat)
    .addHelpText('after', `\n${examples.report}\n`)
    .action(async (path: string, options: { format: ReportFormat }) => {
      setExitCode(await runReport(path, options.format));
    });

  const task = program.command('task')
    .description('Operate server-issued MCP Tasks with redacted JSON evidence.')
    .configureOutput({ writeErr: () => undefined })
    .addHelpText('after', '\nSelect exactly one configured server with --server or --config.\n');

  const selectTaskServer = (command: Command): Command => command
    .option('--server <path>', 'server configuration JSON path')
    .option('--config <path>', 'validated ACL project configuration path');

  selectTaskServer(task.command('start'))
    .description('Invoke a tool in task-aware mode; the server issues the task id.')
    .argument('<tool>', 'task-aware MCP tool name')
    .option('--args <json>', 'JSON object containing tool arguments', '{}')
    .action(async (tool: string, options: TaskServerSelection & { args: string }) => {
      setExitCode(await runTaskStart(tool, options, options.args));
    });

  selectTaskServer(task.command('inspect'))
    .description('Inspect the current state of a server-issued task.')
    .argument('<task-id>', 'server-issued task id')
    .action(async (taskId: string, options: TaskServerSelection) => {
      setExitCode(await runTaskInspect(taskId, options));
    });

  selectTaskServer(task.command('input'))
    .description('Explicitly provide responses requested by an input_required task.')
    .argument('<task-id>', 'server-issued task id')
    .requiredOption('--responses <json>', 'JSON object keyed by requested input id')
    .action(async (taskId: string, options: TaskServerSelection & { responses: string }) => {
      setExitCode(await runTaskInput(taskId, options, options.responses));
    });

  selectTaskServer(task.command('cancel'))
    .description('Request cancellation of a server-issued task.')
    .argument('<task-id>', 'server-issued task id')
    .action(async (taskId: string, options: TaskServerSelection) => {
      setExitCode(await runTaskCancel(taskId, options));
    });

  selectTaskServer(task.command('wait'))
    .description('Wait for a terminal or input_required state without automatic input.')
    .argument('<task-id>', 'server-issued task id')
    .option('--deadline <milliseconds>', 'positive local wait deadline in milliseconds', positiveInteger)
    .action(async (taskId: string, options: TaskServerSelection & { deadline?: number }) => {
      setExitCode(await runTaskWait(taskId, options, options.deadline));
    });

  const bench = program.command('bench')
    .description('Validate or dry-run the bounded MCP Contract Bench.')
    .addHelpText('after', `\n${examples.bench}\n`);

  bench.command('verify')
    .description('Validate benchmark catalogues, tasks, safety bindings, and budgets without connecting.')
    .argument('<catalog>', 'path to the benchmark server catalogue directory')
    .action(async (catalog: string) => {
      const result = await verifyBench(catalog);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      setExitCode(0);
    });

  bench.command('run')
    .description('Create a bounded local dry-run batch artifact without connecting.')
    .argument('<catalog>', 'path to the benchmark server catalogue directory')
    .requiredOption('--batch <id>', 'validated batch budget id')
    .action(async (catalog: string, options: { batch: string }) => {
      const result = await runBench(catalog, { batch: options.batch });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      setExitCode(0);
    });

  bench.command('model-run')
    .description('Run an explicitly configured, bounded model calibration, evaluation, or held-out batch and write a redacted artifact.')
    .argument('<catalog>', 'path to the benchmark server catalogue directory')
    .requiredOption('--batch <id>', 'validated calibration, evaluation-a, evaluation-b, heldout-a, or heldout-b budget id')
    .requiredOption('--model <path>', 'non-secret local model configuration path')
    .option('--heldout-manifest <path>', 'public held-out task selection manifest (required for heldout-a and heldout-b)')
    .option('--heldout-private-manifest <path>', 'private held-out expectation manifest (required for heldout-a and heldout-b)')
    .action(async (catalog: string, options: {
      batch: string;
      model: string;
      heldoutManifest?: string;
      heldoutPrivateManifest?: string;
    }) => {
      validateBenchModelRunOptions({
        batch: options.batch,
        heldoutManifestPath: options.heldoutManifest,
        heldoutPrivateManifestPath: options.heldoutPrivateManifest,
      });
      const result = await runBenchModel(catalog, {
        batch: options.batch,
        modelPath: options.model,
        heldoutManifestPath: options.heldoutManifest,
        heldoutPrivateManifestPath: options.heldoutPrivateManifest,
        operation: createOpenAiCompatibleBenchOperation(),
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      setExitCode(0);
    });

  bench.command('report')
    .description('Write redacted JSON and Markdown aggregate benchmark reports without connecting.')
    .argument('<artifact-directory>', 'directory containing bounded benchmark batch artifacts')
    .action(async (artifactDirectory: string) => {
      const result = await runBenchReport(artifactDirectory);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      setExitCode(0);
    });

  const installExitOverride = (command: Command): void => {
    command.exitOverride();
    for (const child of command.commands) installExitOverride(child);
  };
  installExitOverride(program);
  return program;
}

function taskParserContext(args: readonly string[]): { operation: TaskOperation | null; taskId: string | null } {
  const operation = args[1];
  if (operation === 'start') return { operation, taskId: null };
  if (operation === 'inspect' || operation === 'input' || operation === 'cancel' || operation === 'wait') {
    const taskId = args[2];
    return { operation, taskId: taskId === undefined || taskId.startsWith('-') ? null : taskId };
  }
  return { operation: null, taskId: null };
}

async function secretsForArguments(args: readonly string[]): Promise<string[]> {
  const command = args[0];
  if (command === 'task') {
    const optionValue = (name: string): string | undefined => {
      const index = args.indexOf(name);
      if (index >= 0) return args[index + 1];
      return args.find((argument) => argument.startsWith(`${name}=`))?.slice(name.length + 1);
    };
    const projectPath = optionValue('--config');
    const serverPath = optionValue('--server');
    try {
      if (projectPath !== undefined) return (await loadProjectConfig(projectPath)).secrets;
      if (serverPath !== undefined) return (await loadServerConfig(serverPath)).secrets;
    } catch {
      return [];
    }
  }
  if (command === 'test' || command === 'baseline') {
    const configIndex = args.indexOf('--config');
    const equalsConfig = args.find((argument) => argument.startsWith('--config='));
    const projectPath = configIndex >= 0
      ? args[configIndex + 1]
      : equalsConfig?.slice('--config='.length);
    if (projectPath) {
      try {
        return (await loadProjectConfig(projectPath)).secrets;
      } catch {
        return [];
      }
    }
  }
  if (command !== 'init' && command !== 'inspect' && command !== 'probe' && command !== 'test') return [];
  const configPath = args[1];
  if (!configPath || configPath.startsWith('-')) return [];
  try {
    return (await loadServerConfig(configPath)).secrets;
  } catch {
    return [];
  }
}

export async function main(args = process.argv.slice(2)): Promise<number> {
  let exitCode = 0;
  const program = createProgram((code) => {
    exitCode = code;
  });
  program.exitOverride();
  if (args.length === 0) {
    program.outputHelp();
    return 0;
  }
  try {
    await program.parseAsync(args, { from: 'user' });
    return exitCode;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.code === 'commander.helpDisplayed' || error.code === 'commander.version') {
        return 0;
      }
      if (args[0] === 'task') {
        const secrets = await secretsForArguments(args);
        const context = taskParserContext(args);
        writeTaskErrorEvidence(context.operation, context.taskId, errorMessage(error), secrets);
      }
      return 2;
    }
    const secrets = await secretsForArguments(args);
    const message = redactError(errorMessage(error), secrets);
    if (error instanceof ValidationError) {
      process.stderr.write(`acl: invalid input: ${message}\n`);
      return 2;
    }
    process.stderr.write(`acl: runtime error: ${message}\n`);
    return 3;
  }
}

process.exitCode = await main();
