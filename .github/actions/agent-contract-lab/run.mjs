import { spawn } from 'node:child_process';
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

class ActionError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

function requiredEnvironment(name) {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new ActionError(`required environment variable ${name} is missing`, 3);
  }
  return value;
}

function containedBy(root, candidate) {
  const path = relative(root, candidate);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
}

async function rejectSymlinkComponents(root, candidate, label) {
  const path = relative(root, candidate);
  let current = root;
  for (const component of path.split(sep).filter(Boolean)) {
    current = join(current, component);
    let status;
    try {
      status = await lstat(current);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new ActionError(`${label} does not exist`);
      }
      throw error;
    }
    if (status.isSymbolicLink()) {
      throw new ActionError(`${label} must not contain a symbolic link`);
    }
  }
}

async function resolveExistingInput(workspace, lexical, label) {
  if (!containedBy(workspace, lexical)) {
    throw new ActionError(`${label} resolves outside github.workspace`);
  }
  await rejectSymlinkComponents(workspace, lexical, label);
  const target = await realpath(lexical);
  if (!containedBy(workspace, target)) {
    throw new ActionError(`${label} resolves outside github.workspace`);
  }
  return target;
}

async function resolveCallerInput(workspace, value, label) {
  if (value.length === 0) throw new ActionError(`${label} is required`);
  if (isAbsolute(value)) throw new ActionError(`${label} must be relative to github.workspace`);
  return resolveExistingInput(workspace, resolve(workspace, value), label);
}

async function resolveConfiguredInput(workspace, base, value, label) {
  const lexical = isAbsolute(value) ? resolve(value) : resolve(base, value);
  return resolveExistingInput(workspace, lexical, label);
}

async function secureOutputDirectory(workspace) {
  const artifacts = join(workspace, 'artifacts');
  let status;
  try {
    status = await lstat(artifacts);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    try {
      await mkdir(artifacts);
    } catch (mkdirError) {
      if (mkdirError?.code !== 'EEXIST') throw mkdirError;
    }
    status = await lstat(artifacts);
  }
  if (status.isSymbolicLink() || !status.isDirectory()) {
    throw new ActionError('Action output directory must be a real directory, not a symbolic link');
  }
  const realArtifacts = await realpath(artifacts);
  if (!containedBy(workspace, realArtifacts)) {
    throw new ActionError('Action output directory resolves outside github.workspace');
  }
  return mkdtemp(join(realArtifacts, 'agent-contract-lab-'));
}

async function writeExclusive(path, source) {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(source, 'utf8');
  } finally {
    await handle.close();
  }
}

function runCli(cliPath, args, cwd) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env: process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (stderr.length > 0) process.stderr.write(stderr);
      resolveResult({
        exitCode: typeof code === 'number' ? code : 3,
        signal,
        stdout,
      });
    });
  });
}

function validateJson(source, label) {
  try {
    JSON.parse(source);
  } catch {
    throw new ActionError(`${label} did not produce valid JSON`, 3);
  }
}

async function main() {
  const mode = requiredEnvironment('INPUT_MODE');
  const safetyMode = requiredEnvironment('INPUT_SAFETY_MODE');
  const staticOnly = requiredEnvironment('INPUT_STATIC_ONLY');
  const failOn = requiredEnvironment('INPUT_FAIL_ON');
  if (!['inspect', 'test', 'compare'].includes(mode)) {
    throw new ActionError('mode must be inspect, test, or compare');
  }
  if (safetyMode === 'require-confirmation') {
    throw new ActionError('require-confirmation is rejected in automation');
  }
  if (!['dry-run', 'mock', 'sandbox', 'deny'].includes(safetyMode)) {
    throw new ActionError('safety-mode must be dry-run, mock, sandbox, or deny');
  }
  if (!['true', 'false'].includes(staticOnly)) {
    throw new ActionError('static-only must be true or false');
  }
  if (staticOnly === 'true' && mode !== 'inspect') {
    throw new ActionError('static-only requires mode=inspect');
  }
  if (!['high', 'medium', 'low', 'info', 'none'].includes(failOn)) {
    throw new ActionError('fail-on must be high, medium, low, info, or none');
  }

  const workspace = await realpath(requiredEnvironment('CALLER_WORKSPACE'));
  const actionPath = await realpath(requiredEnvironment('ACTION_PATH'));
  const actionRoot = await realpath(join(actionPath, '../../..'));
  const cliPath = await realpath(join(actionRoot, 'apps/cli/dist/index.js'));
  let configPath;
  let suitePath;
  let baselinePath;
  let currentPath;
  if (mode === 'inspect' || mode === 'test') {
    configPath = await resolveCallerInput(workspace, process.env.INPUT_CONFIG ?? '', 'config');
  }
  if (mode === 'test' && (process.env.INPUT_SUITE ?? '').length > 0) {
    suitePath = await resolveCallerInput(workspace, process.env.INPUT_SUITE, 'suite');
  }
  if (mode === 'compare') {
    baselinePath = await resolveCallerInput(workspace, process.env.INPUT_BASELINE ?? '', 'baseline');
    currentPath = await resolveCallerInput(workspace, process.env.INPUT_CURRENT ?? '', 'current');
  }
  if (mode === 'test') {
    let config;
    try {
      config = JSON.parse(await readFile(configPath, 'utf8'));
    } catch {
      throw new ActionError('config must be readable JSON');
    }
    if ((config.safety?.mode ?? 'dry-run') !== safetyMode) {
      throw new ActionError('safety-mode must match config safety.mode');
    }
    if (suitePath === undefined) {
      suitePath = await resolveConfiguredInput(
        workspace,
        dirname(configPath),
        config.tasks?.suite ?? 'benchmark/tasks',
        'configured suite',
      );
    }
  }

  const outputDirectory = await secureOutputDirectory(workspace);
  const executionDirectory = join(outputDirectory, 'work');
  await mkdir(executionDirectory);
  let artifactPath = '';
  let reportSource = '';
  let cliExit = 2;

  if (mode === 'inspect') {
    const json = await runCli(cliPath, [
      'inspect', configPath, '--format', 'json', '--fail-on', failOn,
    ], executionDirectory);
    cliExit = json.exitCode;
    if (json.stdout.trim().length > 0) {
      validateJson(json.stdout, 'inspect');
      artifactPath = join(outputDirectory, 'inspection.json');
      await writeExclusive(artifactPath, json.stdout);
    }
    const markdown = await runCli(cliPath, [
      'inspect', configPath, '--format', 'markdown', '--fail-on', 'none',
    ], executionDirectory);
    reportSource = markdown.stdout;
  } else if (mode === 'test') {
    const args = ['test', '--config', configPath, '--automation'];
    args.push('--suite', suitePath);
    const test = await runCli(cliPath, args, executionDirectory);
    cliExit = test.exitCode;
    const candidate = join(executionDirectory, 'artifacts/latest-run.json');
    try {
      await rejectSymlinkComponents(executionDirectory, candidate, 'test artifact');
      const realCandidate = await realpath(candidate);
      if (!containedBy(executionDirectory, realCandidate)) {
        throw new ActionError('test artifact resolves outside the isolated execution directory');
      }
      validateJson(await readFile(realCandidate, 'utf8'), 'test');
      artifactPath = realCandidate;
      reportSource = (await runCli(
        cliPath,
        ['report', artifactPath, '--format', 'markdown'],
        executionDirectory,
      )).stdout;
    } catch (error) {
      if (error instanceof ActionError && error.message.includes('does not exist')) {
        artifactPath = '';
      } else if (error?.code === 'ENOENT') {
        artifactPath = '';
      } else {
        throw error;
      }
    }
  } else {
    const json = await runCli(cliPath, ['compare', baselinePath, currentPath], executionDirectory);
    cliExit = json.exitCode;
    if (json.stdout.trim().length > 0) {
      validateJson(json.stdout, 'compare');
      artifactPath = join(outputDirectory, 'comparison.json');
      await writeExclusive(artifactPath, json.stdout);
    }
    const markdown = await runCli(
      cliPath,
      ['compare', baselinePath, currentPath, '--format', 'markdown'],
      executionDirectory,
    );
    if (!markdown.stdout.includes('Agent Contract Lab regression report')) {
      throw new ActionError('comparison Markdown summary is unsupported by the checked-out CLI', 3);
    }
    reportSource = markdown.stdout;
  }

  if (reportSource.trim().length === 0) {
    reportSource = '# Agent Contract Lab\n\nNo Markdown report was produced.\n';
  }
  const reportPath = join(outputDirectory, 'report.md');
  await writeExclusive(reportPath, reportSource);
  await appendFile(requiredEnvironment('GITHUB_STEP_SUMMARY'), [
    '# Agent Contract Lab',
    '',
    `- Mode: \`${mode}\``,
    `- Exit code: \`${cliExit}\``,
    '',
    reportSource,
  ].join('\n'), 'utf8');
  await appendFile(requiredEnvironment('GITHUB_OUTPUT'), [
    `exit-code=${cliExit}`,
    `report-path=${reportPath}`,
    `artifact-path=${artifactPath}`,
    '',
  ].join('\n'), 'utf8');
  return cliExit;
}

try {
  process.exitCode = await main();
} catch (error) {
  const actionError = error instanceof ActionError
    ? error
    : new ActionError(error instanceof Error ? error.message : String(error), 3);
  process.stderr.write(`agent-contract-lab: ${actionError.message}\n`);
  process.exitCode = actionError.exitCode;
}
