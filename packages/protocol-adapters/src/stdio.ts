import type { ChildProcess } from 'node:child_process';
import { Client, type DiscoverResult } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { StdioServerConfig } from './config.js';
import { createProtocolNegotiationEvidence, type ProtocolNegotiationEvidence } from './negotiation.js';
import { probeStdioServer } from './strict-stdio-probe.js';
import { createTaskTransportOwner, type TaskTransportOwner } from './tasks.js';

const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class ManagedStdioTransport extends StdioClientTransport {
  readonly fatal: Promise<never>;
  private fail!: (error: Error) => void;
  private child?: ChildProcess;
  private intentionalClose = false;
  private outputBytes = 0;
  private readonly diagnostics: Buffer[] = [];

  constructor(
    config: StdioServerConfig,
    private readonly maxOutputBytes: number,
  ) {
    super({
      command: config.command,
      args: config.args,
      cwd: config.cwd,
      stderr: 'pipe',
    });
    this.fatal = new Promise<never>((_resolve, reject) => {
      this.fail = reject;
    });
    void this.fatal.catch(() => undefined);

    // Guard stdout at the SDK read-buffer boundary. Oversized bytes are never
    // appended and therefore never reach MCP framing or JSON parsing.
    const readBuffer = Reflect.get(this, '_readBuffer') as {
      append(chunk: Buffer): void;
    };
    const append = readBuffer.append.bind(readBuffer);
    readBuffer.append = (chunk) => {
      if (!this.recordOutput(chunk, false)) {
        append(chunk);
      }
    };
  }

  override async start(): Promise<void> {
    await super.start();
    // SDK v1.29 exposes only pid/stderr publicly. The ChildProcess and read
    // buffer are needed to enforce limits before parsing and retain exit status,
    // so this package pins the SDK version and isolates private access here.
    const child = Reflect.get(this, '_process') as ChildProcess | undefined;
    if (!child) {
      throw new Error('MCP stdio child process did not start');
    }
    this.child = child;

    this.stderr?.on('data', (chunk: Buffer | string) => {
      this.recordOutput(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), true);
    });
    child.once('exit', (code, signal) => {
      if (this.intentionalClose || code === 0) {
        return;
      }
      const status = code === null ? `signal ${signal ?? 'unknown'}` : `exit code ${code}`;
      const diagnostics = Buffer.concat(this.diagnostics).toString('utf8').trim();
      this.fail(new Error(
        `MCP stdio server terminated abnormally with ${status}${diagnostics ? `: ${diagnostics}` : ''}`,
      ));
    });
  }

  async terminate(): Promise<void> {
    this.intentionalClose = true;
    const child = this.child;
    this.child = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    const closed = new Promise<void>((resolve) => {
      child.once('close', () => resolve());
    });
    child.kill('SIGTERM');
    const forceTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }, 500);
    forceTimer.unref();
    await Promise.race([
      closed,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1_000);
        timer.unref();
      }),
    ]);
    clearTimeout(forceTimer);
  }

  override async close(): Promise<void> {
    await this.terminate();
  }

  private recordOutput(chunk: Buffer, diagnostic: boolean): boolean {
    if (diagnostic) {
      const retainedBytes = this.diagnostics.reduce((total, part) => total + part.byteLength, 0);
      const remaining = Math.max(0, this.maxOutputBytes - retainedBytes);
      if (remaining > 0) {
        this.diagnostics.push(chunk.subarray(0, remaining));
      }
    }

    this.outputBytes += chunk.byteLength;
    if (this.outputBytes > this.maxOutputBytes && !this.intentionalClose) {
      this.fail(new Error(
        `MCP stdio child output exceeded the configured limit of ${this.maxOutputBytes} bytes`,
      ));
      void this.terminate();
      return true;
    }
    return this.outputBytes > this.maxOutputBytes;
  }
}

export interface StdioConnection {
  readonly client: Client;
  readonly sourceProtocolVersion: string;
  readonly negotiation: ProtocolNegotiationEvidence;
  readonly taskTransport: TaskTransportOwner;
  readonly timeoutMs: number;
  run<T>(
    operation: Promise<T>,
    label: string,
    deadline?: { durationMs: number; message: string },
  ): Promise<T>;
  close(): Promise<void>;
}

export async function connectStdio(
  config: StdioServerConfig,
  timeoutMs: number,
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
): Promise<StdioConnection> {
  const verdict = await probeStdioServer(config, timeoutMs);
  const transport = new ManagedStdioTransport(config, maxOutputBytes);
  const taskTransport = createTaskTransportOwner(transport);
  const client = new Client({ name: 'agent-contract-lab', version: '0.1.0' });

  const run = async <T>(
    operation: Promise<T>,
    label: string,
    deadline?: { durationMs: number; message: string },
  ): Promise<T> => {
    const durationMs = deadline?.durationMs ?? timeoutMs;
    let timeout: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error(deadline?.message ?? `${label} timed out after ${durationMs} ms`));
      }, durationMs);
      timeout.unref();
    });
    try {
      return await Promise.race([operation, transport.fatal, timeoutPromise]);
    } catch (error) {
      await transport.terminate();
      throw asError(error);
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  };

  const prior = verdict.kind === 'legacy'
    ? { kind: 'legacy' as const }
    : {
        kind: 'modern' as const,
        discover: verdict.discover as unknown as DiscoverResult,
      };
  await run(client.connect(taskTransport, { prior }), 'MCP stdio connection');
  const sourceProtocolVersion = client.getNegotiatedProtocolVersion();
  if (sourceProtocolVersion === undefined) {
    await client.close();
    throw new Error('MCP stdio server did not negotiate a protocol version');
  }

  return {
    client,
    sourceProtocolVersion,
    negotiation: createProtocolNegotiationEvidence(
      sourceProtocolVersion,
      verdict.kind === 'legacy' ? 'legacy-fallback' : 'modern-discovery',
    ),
    taskTransport,
    timeoutMs,
    run,
    async close() {
      await client.close();
    },
  };
}
