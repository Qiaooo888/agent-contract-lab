import {
  assertJsonSerializable,
  hashContract,
  type JsonValue,
} from '@acl/core';
import {
  CallToolResultSchema,
  ContentBlockSchema,
} from '@modelcontextprotocol/sdk/types.js';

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

function contentArray(content: JsonValue): JsonValue[] {
  if (!Array.isArray(content)) {
    throw new TypeError('MCP tool result content must be an array');
  }
  for (const [index, block] of content.entries()) {
    const parsed = ContentBlockSchema.safeParse(block);
    if (!parsed.success) {
      throw new TypeError(`MCP tool result content block ${index} was malformed`, {
        cause: parsed.error,
      });
    }
  }
  return content;
}

function textBlocks(content: readonly JsonValue[]): string[] {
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

function parseTextResult(text: string): JsonValue {
  try {
    return jsonValue(JSON.parse(text), 'MCP JSON text result');
  } catch {
    return text;
  }
}

function jsonObjectTextRepresentations(content: readonly JsonValue[]): JsonValue[] {
  return textBlocks(content).flatMap((text) => {
    try {
      const parsed = jsonValue(JSON.parse(text), 'MCP JSON text result');
      return parsed !== null && !Array.isArray(parsed) && typeof parsed === 'object'
        ? [parsed]
        : [];
    } catch {
      return [];
    }
  });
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

  const content = contentArray(envelope.content!);
  const structured = Object.hasOwn(envelope, 'structuredContent')
    ? jsonObject(envelope.structuredContent!, 'MCP structured tool result')
    : undefined;
  const parsedEnvelope = CallToolResultSchema.safeParse(envelope);
  if (!parsedEnvelope.success) {
    throw new TypeError('MCP tool result envelope was malformed', {
      cause: parsedEnvelope.error,
    });
  }
  if (envelope.isError === true) {
    const diagnostic = textBlocks(content).join('\n').trim();
    throw new Error(diagnostic || 'MCP tool reported an error');
  }

  if (structured === undefined) {
    const text = content.length === 1 ? textBlocks(content) : [];
    return text.length === 1 ? parseTextResult(text[0]!) : content;
  }

  const textRepresentations = jsonObjectTextRepresentations(content);
  if (textRepresentations.length === 1
    && hashContract(textRepresentations[0]!) !== hashContract(structured)) {
    throw new TypeError('Conflicting MCP tool result content');
  }
  return structured;
}
