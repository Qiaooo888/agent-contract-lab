import { redactSensitiveData } from '@acl/core';

export class ValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ValidationError';
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function redactError(message: string, secrets: readonly string[] = []): string {
  return redactSensitiveData(message, { sensitiveValues: secrets })
    .replace(/(authorization["']?\s*[:=]\s*["']?)([^\s"',}]+)/gi, '$1[REDACTED]')
    .replace(/(bearer\s+)[^\s"',}]+/gi, '$1[REDACTED]');
}
