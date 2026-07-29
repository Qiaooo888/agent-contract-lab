export type ConnectionMode =
  | 'modern-discovery'
  | 'legacy-initialize'
  | 'legacy-fallback';

export interface ProtocolNegotiationEvidence {
  readonly protocolVersion: string;
  readonly connectionMode: ConnectionMode;
}

export type ModernDiscoveryClassification = 'legacy' | 'invalid';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Returns legacy only for a matching JSON-RPC Method not found reply to a
 * disposable server/discover request. All other shapes are fail-closed.
 */
export function classifyModernDiscoveryResponse(
  requestId: number,
  response: unknown,
): ModernDiscoveryClassification {
  if (!isObject(response) || response.jsonrpc !== '2.0' || response.id !== requestId) {
    return 'invalid';
  }
  const error = response.error;
  if (!isObject(error) || error.code !== -32601 || typeof error.message !== 'string') {
    return 'invalid';
  }
  return 'legacy';
}

export function createProtocolNegotiationEvidence(
  protocolVersion: string,
  connectionMode: ConnectionMode,
): ProtocolNegotiationEvidence {
  if (protocolVersion.length === 0) {
    throw new TypeError('protocolVersion must not be empty');
  }
  return Object.freeze({ protocolVersion, connectionMode });
}
