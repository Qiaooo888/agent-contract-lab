import {
  assertJsonSerializable,
  hashContract,
  type JsonValue,
} from '@acl/core';

function jsonValue(value: unknown, context: string): JsonValue {
  try {
    assertJsonSerializable(value);
    return value;
  } catch (error) {
    throw new TypeError(`${context} was not JSON-serializable`, { cause: error });
  }
}

function jsonObject(value: JsonValue, context: string): Record<string, JsonValue> {
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new TypeError(`${context} must be a JSON object`);
  }
  return value;
}

function textBlocks(content: JsonValue): string[] {
  if (!Array.isArray(content)) {
    throw new TypeError('MCP tool result content must be an array');
  }
  return content.flatMap((item) => (
    item !== null
    && !Array.isArray(item)
    && typeof item === 'object'
    && item.type === 'text'
    && typeof item.text === 'string'
      ? [item.text]
      : []
  ));
}

function singleTextContent(content: JsonValue): string {
  const text = textBlocks(content);
  if (!Array.isArray(content) || content.length !== 1 || text.length !== 1) {
    throw new TypeError('MCP tool result must contain exactly one usable text result');
  }
  return text[0]!;
}

function parseTextResult(text: string): JsonValue {
  try {
    return jsonValue(JSON.parse(text), 'MCP JSON text result');
  } catch {
    return text;
  }
}

/** Converts an SDK CallToolResult envelope into protocol-neutral JSON data. */
export function normalizeCallToolResult(value: unknown): JsonValue {
  const envelope = jsonObject(jsonValue(value, 'MCP tool result'), 'MCP tool result');
  if (!Object.hasOwn(envelope, 'content')) {
    throw new TypeError('MCP tool result is missing content');
  }
  if (Object.hasOwn(envelope, 'isError') && typeof envelope.isError !== 'boolean') {
    throw new TypeError('MCP tool result isError must be boolean');
  }

  const content = envelope.content!;
  if (envelope.isError === true) {
    const diagnostic = textBlocks(content).join('\n').trim();
    throw new Error(diagnostic || 'MCP tool reported an error');
  }

  const text = singleTextContent(content);
  const parsedText = parseTextResult(text);
  if (!Object.hasOwn(envelope, 'structuredContent')) {
    return parsedText;
  }

  const structured = jsonObject(envelope.structuredContent!, 'MCP structured tool result');
  if (
    typeof parsedText === 'string'
    || hashContract(parsedText) !== hashContract(structured)
  ) {
    throw new TypeError('Conflicting MCP tool result content');
  }
  return structured;
}
