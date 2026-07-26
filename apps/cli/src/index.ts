#!/usr/bin/env node
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { runCompare } from './commands/compare.js';
import { runInspect } from './commands/inspect.js';
import { runReport, type ReportFormat } from './commands/report.js';
import { runTest } from './commands/test.js';
import { ValidationError, errorMessage, redactError } from './errors.js';
import { loadServerConfig } from './io.js';

const examples = {
  inspect: 'Examples:\n  acl inspect fixtures/adversarial-server/stdio.json\n  acl inspect fixtures/good-server/stdio.json',
  test: 'Examples:\n  acl test fixtures/good-server/stdio.json --suite benchmark/tasks\n  acl test fixtures/adversarial-server/stdio.json --suite benchmark/tasks',
  compare: 'Examples:\n  acl compare benchmark/baselines/adversarial.json benchmark/baselines/good.json',
  report: 'Examples:\n  acl report artifacts/latest-run.json --format json\n  acl report artifacts/latest-run.json --format markdown',
};

function reportFormat(value: string): ReportFormat {
  if (value !== 'json' && value !== 'markdown') {
    throw new InvalidArgumentError('format must be "json" or "markdown"');
  }
  return value;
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
  acl inspect <server-config>
  acl test <server-config> --suite <directory>
  acl compare <baseline> <current>
  acl report <run-result> --format <json|markdown>

Exit codes: 0 success, 1 threshold breach, 2 invalid input, 3 runtime failure

Local fixture examples:
  acl inspect fixtures/adversarial-server/stdio.json
  acl test fixtures/good-server/stdio.json --suite benchmark/tasks
`);

  program.command('inspect')
    .description('Inspect normalized tool contracts from a configured MCP server.')
    .argument('<server-config>', 'path to a local JSON server configuration')
    .addHelpText('after', `\n${examples.inspect}\n`)
    .action(async (configPath: string) => {
      setExitCode(await runInspect(configPath));
    });

  program.command('test')
    .description('Run a deterministic benchmark task suite against a configured MCP server.')
    .argument('<server-config>', 'path to a local JSON server configuration')
    .requiredOption('--suite <directory>', 'directory containing declarative JSON tasks')
    .addHelpText('after', `\n${examples.test}\n`)
    .action(async (configPath: string, options: { suite: string }) => {
      setExitCode(await runTest(configPath, options.suite));
    });

  program.command('compare')
    .description('Compare persisted baseline and current run artifacts.')
    .argument('<baseline>', 'baseline run JSON file')
    .argument('<current>', 'current run JSON file')
    .addHelpText('after', `\n${examples.compare}\n`)
    .action(async (baseline: string, current: string) => {
      setExitCode(await runCompare(baseline, current));
    });

  program.command('report')
    .description('Render persisted run results as JSON or GitHub-ready Markdown.')
    .argument('<run-result>', 'run result JSON file')
    .requiredOption('--format <format>', 'output format: json or markdown', reportFormat)
    .addHelpText('after', `\n${examples.report}\n`)
    .action(async (path: string, options: { format: ReportFormat }) => {
      setExitCode(await runReport(path, options.format));
    });

  for (const command of program.commands) {
    command.exitOverride();
  }
  return program;
}

async function secretsForArguments(args: readonly string[]): Promise<string[]> {
  const command = args[0];
  if (command !== 'inspect' && command !== 'test') return [];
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
