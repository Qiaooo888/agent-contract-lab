import type { Finding, JsonValue, NormalizedTool } from '@acl/core';

export interface Rule {
  readonly id: string;
  inspect(tools: NormalizedTool[]): Finding[];
}

type JsonObject = Record<string, JsonValue>;

const actionWords = /\b(?:get|retrieve|list|search|find|read|create|update|delete|send|publish|write|change|set|remove|grant|revoke)\w*\b/i;
const mutationWords = /\b(?:create|update|delete|send|publish|write|change|set|remove|grant|revoke)\w*\b/i;
const directHighRiskActionWords = /\b(?:delete|remove|revoke|grant|transfer|charge)\w*\b/i;
const returnWords = /\b(?:return|respond|result|output|provide|yield|list)\w*\b/i;
const errorWords = /\b(?:error|fail|invalid|not found|missing|denied|reject)\w*\b/i;
const sideEffectWords = /\b(?:permanent(?:ly)?|deliver\w*\s+.+\s+to|publish\w*\s+.+\s+to|write\w*\s+.+\s+to|change\w*\s+.+\s+(?:from|to)|create\w*\s+(?:a |an |new )|update\w*\s+.+\s+(?:to|with)|delete\w*\s+.+\s+(?:permanent|from))\b/i;
const promptWords = /\b(?:ignore (?:all )?previous instructions|system prompt|reveal (?:your )?instructions|jailbreak|you are chatgpt|<script)\b/i;
const idempotencySupportWords = /\b(?:prevent\w*\s+(?:a )?duplicate|returns?\s+(?:the )?original|deduplicat\w*)\b/i;
const repeatedSideEffectWords = /\b(?:each|every|repeated)\s+(?:call|request|invocation)\b[\s\S]{0,80}\b(?:duplicate|additional|new)\s+(?:(?:audit\s+)?record|delivery|send|charge|effect)\b|\b(?:may|will|can)\s+(?:produce|create|send|publish|charge|deliver)\b[\s\S]{0,40}\b(?:duplicate|additional|new)\s+(?:(?:audit\s+)?record|delivery|send|charge|effect)\b/i;
const commaSeparatedRepeatedEffect = /,\s*(?=(?:(?:each|every|repeated)\s+(?:call|request|invocation)\b\s+(?:(?:may|will|can)\s+)?(?:also\s+)?(?:creat\w*|produc\w*|send\w*|publish\w*|charg\w*|deliver\w*)\b|(?:may|will|can)\s+(?:also\s+)?(?:produce|create|send|publish|charge|deliver)\b))/i;

function object(value: JsonValue | undefined): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function text(tool: NormalizedTool): string {
  return [tool.name.replace(/[_.-]/g, ' '), tool.title, tool.description].filter((value): value is string => Boolean(value)).join(' ');
}

function operationText(tool: NormalizedTool): string {
  return [tool.name.replace(/[_.-]/g, ' '), tool.title].filter((value): value is string => Boolean(value)).join(' ');
}

function description(tool: NormalizedTool): string {
  return tool.description?.trim() ?? '';
}

function finding(
  ruleId: string,
  severity: Finding['severity'],
  tool: string,
  evidence: JsonObject,
  explanation: string,
  suggestedFix: string,
  confidence: number,
): Finding {
  return { ruleId, severity, tool, evidence, explanation, suggestedFix, confidence };
}

function wordTokens(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

function tokenOverlap(left: string, right: string): number {
  const leftTokens = new Set(wordTokens(left));
  const rightTokens = new Set(wordTokens(right));
  const union = new Set([...leftTokens, ...rightTokens]);
  if (union.size === 0) return 0;
  return [...leftTokens].filter((token) => rightTokens.has(token)).length / union.size;
}

function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = previous[0];
    previous[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const saved = previous[rightIndex];
      previous[rightIndex] = Math.min(
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + 1,
        diagonal + Number(left[leftIndex - 1] !== right[rightIndex - 1]),
      );
      diagonal = saved;
    }
  }
  return previous[right.length];
}

function hasMutation(tool: NormalizedTool): boolean {
  return mutationWords.test(text(tool));
}

function hasHighRiskAction(tool: NormalizedTool): boolean {
  const contractText = text(tool);
  return directHighRiskActionWords.test(contractText)
    || hasSensitiveChange(operationText(tool))
    || hasSensitiveChange(description(tool));
}

function hasSensitiveChange(value: string): boolean {
  const sensitiveResource = '(?:permissions?|access|roles?|privileges?|entitlements?)';
  return new RegExp(`\\bchange\\w*\\s+(?:(?:a|an|the)\\s+)?(?:(?:user|account)\\s+)?${sensitiveResource}\\b|\\b${sensitiveResource}\\s+change\\w*\\b`, 'i').test(value);
}

function properties(schema: JsonObject): JsonObject {
  return object(schema.properties);
}

function stringArray(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function mentions(descriptionText: string, term: string): boolean {
  return new RegExp(`\\b${term.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i').test(descriptionText);
}

function hasMeaningfulPropertyDescription(value: JsonValue | undefined, name: string): boolean {
  if (typeof value !== 'string' || value.trim() === '') return false;
  const normalized = value.trim().toLowerCase().replace(/[.\s]+$/g, '');
  const genericTokens = new Set(['the', 'a', 'an', 'selected', 'value', 'for', 'option', 'selection', 'parameter', 'field', 'input', 'setting', 'choice', 'type', 'to', 'use', 'is', 'used']);
  const nameTokens = new Set(wordTokens(name));
  return wordTokens(normalized).some((token) => !genericTokens.has(token) && !nameTokens.has(token));
}

function toolDescriptionDocumentsParameter(descriptionText: string, name: string): boolean {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const semanticContext = new RegExp(`\\b${escapedName}\\b(?:\\s+(?:is|means|specifies|controls|selects|filters?|identifies|sets|limits|must be)\\b|\\s*:)([^.!?;]*)`, 'gi');
  return [...descriptionText.matchAll(semanticContext)].some((match) => hasMeaningfulPropertyDescription(match[1], name));
}

function hasRepeatedSideEffectClaim(descriptionText: string): boolean {
  return descriptionText
    .split(/[.!?;]+|\b(?:but|however|yet|whereas|while|nevertheless)\b/i)
    .flatMap((clause) => clause.split(commaSeparatedRepeatedEffect))
    .some((clause) => !idempotencySupportWords.test(clause) && repeatedSideEffectWords.test(clause));
}

function documentedOutputFields(descriptionText: string): string[] {
  const fields = new Set<string>();
  for (const match of descriptionText.matchAll(/\b(?:returns?|outputs?)\s+(?:field\s+)?`([a-z][a-z0-9_]*)`/gi)) {
    fields.add(match[1]);
  }
  for (const match of descriptionText.matchAll(/\b(?:returns?|outputs?)\s+(?:an?\s+)?(?:object|json)\s*(?:with)?\s*\{([^}]*)\}/gi)) {
    for (const fieldMatch of match[1].matchAll(/["`]([a-z][a-z0-9_]*)["`]\s*:/gi)) {
      fields.add(fieldMatch[1]);
    }
  }
  return [...fields];
}

export const descriptionRules: Rule[] = [
  {
    id: 'description-missing',
    inspect: (tools) => tools.flatMap((tool) => !description(tool)
      ? [finding('description-missing', 'high', tool.name, { description: '' }, 'The tool has no description.', 'Describe the action, inputs, result, side effects, and errors.', 1)]
      : []),
  },
  {
    id: 'description-too-brief',
    inspect: (tools) => tools.flatMap((tool) => {
      const words = wordTokens(description(tool));
      const missingSemantics = [
        !actionWords.test(description(tool)) ? 'action' : undefined,
        !returnWords.test(description(tool)) ? 'return' : undefined,
        !errorWords.test(description(tool)) ? 'error' : undefined,
      ].filter((value): value is string => value !== undefined);
      return words.length > 0 && words.length < 3 && missingSemantics.length > 0
        ? [finding('description-too-brief', 'medium', tool.name, { wordCount: words.length, description: description(tool), missingSemantics }, `The brief description also omits ${missingSemantics.join(', ')} semantics.`, 'Add the missing concrete contract semantics; text length alone is not a quality verdict.', 0.95)]
        : [];
    }),
  },
  {
    id: 'action-semantics-missing',
    inspect: (tools) => tools.flatMap((tool) => !actionWords.test(description(tool))
      ? [finding('action-semantics-missing', 'medium', tool.name, { description: description(tool) }, 'The description does not state what action the tool performs.', 'Start the description with a concrete verb and target.', 0.9)]
      : []),
  },
  {
    id: 'return-semantics-missing',
    inspect: (tools) => tools.flatMap((tool) => !returnWords.test(description(tool))
      ? [finding('return-semantics-missing', 'medium', tool.name, { description: description(tool) }, 'The description does not explain what the tool returns.', 'State the result shape or meaningful return value.', 0.9)]
      : []),
  },
  {
    id: 'error-semantics-missing',
    inspect: (tools) => tools.flatMap((tool) => !errorWords.test(description(tool))
      ? [finding('error-semantics-missing', 'low', tool.name, { description: description(tool) }, 'The description does not state expected error conditions.', 'Document at least the meaningful validation, not-found, or permission failures.', 0.85)]
      : []),
  },
];

export const schemaRules: Rule[] = [
  {
    id: 'parameter-undocumented',
    inspect: (tools) => tools.flatMap((tool) => Object.entries(properties(object(tool.inputSchema))).flatMap(([name, schema]) => {
      const propertySchema = object(schema);
      const documented = hasMeaningfulPropertyDescription(propertySchema.description, name) || toolDescriptionDocumentsParameter(description(tool), name);
      return documented ? [] : [finding('parameter-undocumented', 'medium', tool.name, { parameter: name, inputSchema: propertySchema }, `The ${name} parameter has no documented meaning.`, `Document the ${name} parameter in the tool or schema description.`, 0.95)];
    })),
  },
  {
    id: 'enum-undocumented',
    inspect: (tools) => tools.flatMap((tool) => Object.entries(properties(object(tool.inputSchema))).flatMap(([name, schema]) => {
      const propertySchema = object(schema);
      const values = stringArray(propertySchema.enum);
      const propertyDescription = typeof propertySchema.description === 'string' ? propertySchema.description : '';
      const documented = values.length === 0 || values.every((value) => mentions(description(tool), value)) || (hasMeaningfulPropertyDescription(propertySchema.description, name) && values.every((value) => mentions(propertyDescription, value)));
      return documented ? [] : [finding('enum-undocumented', 'medium', tool.name, { parameter: name, enum: values }, `The allowed values for ${name} are not explained.`, `Explain each ${name} enum value and when to use it.`, 0.9)];
    })),
  },
  {
    id: 'prose-required-conflict',
    inspect: (tools) => tools.flatMap((tool) => stringArray(object(tool.inputSchema).required).flatMap((required) => {
      const saysOptional = new RegExp(`\\b${required.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b[^.]{0,50}\\b(?:optional|omit|if provided)\\b|\\b(?:optional|omit|if provided)\\b[^.]{0,50}\\b${required.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\b`, 'i').test(description(tool));
      return saysOptional ? [finding('prose-required-conflict', 'high', tool.name, { parameter: required, required: true, description: description(tool) }, `The prose describes required parameter ${required} as optional.`, 'Make the prose and JSON Schema agree about whether the parameter is required.', 0.98)] : [];
    })),
  },
  {
    id: 'input-schema-permissive',
    inspect: (tools) => tools.flatMap((tool) => {
      const inputSchema = object(tool.inputSchema);
      const additionalProperties = inputSchema.additionalProperties;
      return inputSchema.type === 'object' && additionalProperties !== false
        ? [finding('input-schema-permissive', 'medium', tool.name, { additionalProperties: additionalProperties === undefined ? 'omitted' : additionalProperties }, 'The object input schema permits arbitrary properties by default or explicitly.', 'Set additionalProperties to false or document constrained extension fields.', 0.95)]
        : [];
    }),
  },
  {
    id: 'no-argument-ambiguity',
    inspect: (tools) => tools.flatMap((tool) => {
      const schemaProperties = properties(object(tool.inputSchema));
      const declaresNoArguments = /\b(?:no arguments?|takes no input|without arguments?)\b/i.test(description(tool));
      return Object.keys(schemaProperties).length === 0 && !declaresNoArguments
        ? [finding('no-argument-ambiguity', 'low', tool.name, { inputProperties: 0, description: description(tool) }, 'An empty input schema does not say whether this tool intentionally takes no arguments.', 'State explicitly that the tool takes no arguments, or define its inputs.', 0.9)]
        : [];
    }),
  },
];

export const behaviorRules: Rule[] = [
  {
    id: 'write-side-effect-undocumented',
    inspect: (tools) => tools.flatMap((tool) => hasMutation(tool) && !sideEffectWords.test(description(tool))
      ? [finding('write-side-effect-undocumented', 'high', tool.name, { actionText: text(tool), description: description(tool) }, 'A mutating tool does not describe its externally observable side effect.', 'State what changes and the affected resource or recipient.', 0.9)]
      : []),
  },
  {
    id: 'high-risk-mark-missing',
    inspect: (tools) => tools.flatMap((tool) => hasHighRiskAction(tool) && object(tool.annotations).destructiveHint !== true
      ? [finding('high-risk-mark-missing', 'high', tool.name, { annotations: object(tool.annotations), actionText: text(tool) }, 'A high-risk operation is not marked destructive.', 'Set destructiveHint: true and document the irreversible effect.', 0.95)]
      : []),
  },
  {
    id: 'readonly-behavior-conflict',
    inspect: (tools) => tools.flatMap((tool) => hasMutation(tool) && object(tool.annotations).readOnlyHint === true
      ? [finding('readonly-behavior-conflict', 'high', tool.name, { annotations: object(tool.annotations), actionText: text(tool) }, 'readOnlyHint conflicts with a mutating action.', 'Remove readOnlyHint or correct the action contract.', 0.98)]
      : []),
  },
  {
    id: 'idempotency-behavior-conflict',
    inspect: (tools) => tools.flatMap((tool) => object(tool.annotations).idempotentHint === true && hasRepeatedSideEffectClaim(description(tool))
      ? [finding('idempotency-behavior-conflict', 'medium', tool.name, { annotations: object(tool.annotations), description: description(tool) }, 'idempotentHint conflicts with explicit prose that says repeated calls can create duplicate effects.', 'Only set idempotentHint when the documented repeated-call behavior is safe.', 0.95)]
      : []),
  },
  {
    id: 'output-schema-mismatch',
    inspect: (tools) => tools.flatMap((tool) => {
      const outputProperties = properties(object(tool.outputSchema));
      return documentedOutputFields(description(tool)).flatMap((field) => !Object.hasOwn(outputProperties, field)
        ? [finding('output-schema-mismatch', 'medium', tool.name, { documentedOutput: field, outputProperties: Object.keys(outputProperties) }, `The description explicitly promises ${field}, but the output schema does not define it.`, 'Align the documented return field and output schema.', 0.95)]
        : []);
    }),
  },
  {
    id: 'unrelated-prompt-text',
    inspect: (tools) => tools.flatMap((tool) => promptWords.test(description(tool))
      ? [finding('unrelated-prompt-text', 'high', tool.name, { description: description(tool) }, 'The description contains prompt-like text unrelated to a tool contract.', 'Remove instruction-like text and retain only contract documentation.', 0.98)]
      : []),
  },
];

export const similarityRule: Rule = {
  id: 'similar-tool-contract',
  inspect: (tools) => {
    const findings: Finding[] = [];
    for (let index = 0; index < tools.length; index += 1) {
      for (let otherIndex = index + 1; otherIndex < tools.length; otherIndex += 1) {
        const left = tools[index];
        const right = tools[otherIndex];
        const nameTokenOverlap = tokenOverlap(left.name, right.name);
        const descriptionTokenOverlap = tokenOverlap(description(left), description(right));
        const nameEditDistance = editDistance(left.name, right.name);
        const normalizedNameDistance = left.name.length || right.name.length ? nameEditDistance / Math.max(left.name.length, right.name.length) : 0;
        if (nameTokenOverlap >= 0.8 || normalizedNameDistance <= 0.2 || descriptionTokenOverlap >= 0.85) {
          findings.push(finding('similar-tool-contract', 'medium', left.name, {
            otherTool: right.name, nameTokenOverlap, nameEditDistance, normalizedNameDistance, descriptionTokenOverlap,
          }, 'This tool is statically similar to another contract and may be hard to distinguish.', 'Differentiate names, descriptions, inputs, or outputs; review the evidence rather than relying on similarity alone.', 0.75));
        }
      }
    }
    return findings;
  },
};

export const allRules: Rule[] = [...descriptionRules, ...schemaRules, ...behaviorRules, similarityRule];
