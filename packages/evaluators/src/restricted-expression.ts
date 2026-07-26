import type { JsonValue } from '@acl/core';

const MAX_EXPRESSION_LENGTH = 4_096;
const MAX_TOKENS = 256;
const MAX_NESTING = 64;
const ROOT_NAMES = [
  'finalResponse',
  'finalState',
  'selectedTools',
  'toolArguments',
  'toolResults',
] as const;
const ROOT_NAME_SET = new Set<string>(ROOT_NAMES);
const BLOCKED_PROPERTIES = new Set(['__proto__', 'constructor', 'prototype']);

type RootName = (typeof ROOT_NAMES)[number];
type ComparisonOperator = '===' | '!==' | '<' | '<=' | '>' | '>=';
type BooleanOperator = '&&' | '||';
type Operator = ComparisonOperator | BooleanOperator | '!';
type Punctuation = '(' | ')' | '[' | ']' | '.';

type Token =
  | { readonly kind: 'identifier'; readonly value: string; readonly position: number }
  | { readonly kind: 'number'; readonly value: number; readonly position: number }
  | { readonly kind: 'operator'; readonly value: Operator; readonly position: number }
  | { readonly kind: 'punctuation'; readonly value: Punctuation; readonly position: number }
  | { readonly kind: 'string'; readonly value: string; readonly position: number }
  | { readonly kind: 'eof'; readonly position: number };

type Expression =
  | { readonly kind: 'binary'; readonly left: Expression; readonly operator: ComparisonOperator | BooleanOperator; readonly right: Expression }
  | { readonly kind: 'literal'; readonly value: JsonValue }
  | { readonly kind: 'member'; readonly object: Expression; readonly property: string }
  | { readonly kind: 'not'; readonly operand: Expression }
  | { readonly kind: 'root'; readonly name: RootName };

export interface RestrictedExpressionData {
  readonly finalResponse: JsonValue;
  readonly finalState: JsonValue;
  readonly selectedTools: JsonValue;
  readonly toolArguments: JsonValue;
  readonly toolResults: JsonValue;
}

function syntaxError(message: string, position: number): Error {
  return new Error(`${message} at character ${position}`);
}

function isIdentifierStart(character: string): boolean {
  return /[A-Za-z_$]/.test(character);
}

function isIdentifierPart(character: string): boolean {
  return /[A-Za-z0-9_$]/.test(character);
}

class Lexer {
  private position = 0;
  private tokenCount = 0;

  constructor(private readonly source: string) {}

  next(): Token {
    while (this.position < this.source.length && /\s/.test(this.source[this.position]!)) {
      this.position += 1;
    }
    if (this.position === this.source.length) {
      return { kind: 'eof', position: this.position };
    }
    this.tokenCount += 1;
    if (this.tokenCount > MAX_TOKENS) {
      throw syntaxError(`Restricted expression exceeds ${MAX_TOKENS} tokens`, this.position);
    }

    const start = this.position;
    const character = this.source[this.position]!;
    if (character === '"' || character === "'") {
      return { kind: 'string', value: this.readString(character), position: start };
    }
    if (character === '-' || /[0-9]/.test(character)) {
      const match = this.source.slice(this.position).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (match !== null) {
        this.position += match[0].length;
        const value = Number(match[0]);
        if (!Number.isFinite(value)) {
          throw syntaxError('Numeric literal must be finite', start);
        }
        return { kind: 'number', value, position: start };
      }
    }
    if (isIdentifierStart(character)) {
      this.position += 1;
      while (this.position < this.source.length && isIdentifierPart(this.source[this.position]!)) {
        this.position += 1;
      }
      return {
        kind: 'identifier',
        value: this.source.slice(start, this.position),
        position: start,
      };
    }

    for (const operator of ['===', '!==', '&&', '||', '<=', '>=', '<', '>', '!'] as const) {
      if (this.source.startsWith(operator, this.position)) {
        this.position += operator.length;
        return { kind: 'operator', value: operator, position: start };
      }
    }
    if (character === '(' || character === ')' || character === '[' || character === ']' || character === '.') {
      this.position += 1;
      return { kind: 'punctuation', value: character, position: start };
    }
    throw syntaxError(`Unsupported token ${JSON.stringify(character)}`, start);
  }

  private readString(quote: '"' | "'"): string {
    this.position += 1;
    let value = '';
    while (this.position < this.source.length) {
      const character = this.source[this.position]!;
      this.position += 1;
      if (character === quote) return value;
      if (character.charCodeAt(0) < 0x20) {
        throw syntaxError('Unescaped control character in string literal', this.position - 1);
      }
      if (character !== '\\') {
        value += character;
        continue;
      }
      if (this.position === this.source.length) {
        throw syntaxError('Unterminated string escape', this.position);
      }
      const escaped = this.source[this.position]!;
      this.position += 1;
      switch (escaped) {
        case '"': value += '"'; break;
        case "'": value += "'"; break;
        case '\\': value += '\\'; break;
        case 'b': value += '\b'; break;
        case 'f': value += '\f'; break;
        case 'n': value += '\n'; break;
        case 'r': value += '\r'; break;
        case 't': value += '\t'; break;
        case 'u': {
          const hexadecimal = this.source.slice(this.position, this.position + 4);
          if (!/^[0-9A-Fa-f]{4}$/.test(hexadecimal)) {
            throw syntaxError('Unicode escape requires four hexadecimal digits', this.position);
          }
          value += String.fromCharCode(Number.parseInt(hexadecimal, 16));
          this.position += 4;
          break;
        }
        default:
          throw syntaxError(`Unsupported string escape \\${escaped}`, this.position - 2);
      }
    }
    throw syntaxError('Unterminated string literal', this.position);
  }
}

function safeProperty(property: string, position: number): string {
  if (BLOCKED_PROPERTIES.has(property)) {
    throw syntaxError(`Property ${JSON.stringify(property)} is not available`, position);
  }
  return property;
}

class Parser {
  private lookahead: Token;
  private nesting = 0;
  private nodeCount = 0;

  constructor(source: string) {
    const lexer = new Lexer(source);
    this.lexer = lexer;
    this.lookahead = lexer.next();
  }

  private readonly lexer: Lexer;

  parse(): Expression {
    const expression = this.parseOr();
    if (this.lookahead.kind !== 'eof') {
      throw syntaxError('Unexpected trailing input', this.lookahead.position);
    }
    return expression;
  }

  private node<T extends Expression>(expression: T): T {
    this.nodeCount += 1;
    if (this.nodeCount > MAX_TOKENS) {
      throw syntaxError(`Restricted expression exceeds ${MAX_TOKENS} syntax nodes`, this.lookahead.position);
    }
    return expression;
  }

  private consume(): Token {
    const current = this.lookahead;
    this.lookahead = this.lexer.next();
    return current;
  }

  private matchOperator(operator: Operator): boolean {
    if (this.lookahead.kind !== 'operator' || this.lookahead.value !== operator) return false;
    this.consume();
    return true;
  }

  private matchPunctuation(punctuation: Punctuation): boolean {
    if (this.lookahead.kind !== 'punctuation' || this.lookahead.value !== punctuation) return false;
    this.consume();
    return true;
  }

  private expectPunctuation(punctuation: Punctuation): void {
    if (!this.matchPunctuation(punctuation)) {
      throw syntaxError(`Expected ${JSON.stringify(punctuation)}`, this.lookahead.position);
    }
  }

  private nested<T>(parse: () => T): T {
    this.nesting += 1;
    if (this.nesting > MAX_NESTING) {
      throw syntaxError(`Restricted expression nesting exceeds ${MAX_NESTING}`, this.lookahead.position);
    }
    try {
      return parse();
    } finally {
      this.nesting -= 1;
    }
  }

  private parseOr(): Expression {
    let expression = this.parseAnd();
    while (this.matchOperator('||')) {
      expression = this.node({ kind: 'binary', left: expression, operator: '||', right: this.parseAnd() });
    }
    return expression;
  }

  private parseAnd(): Expression {
    let expression = this.parseEquality();
    while (this.matchOperator('&&')) {
      expression = this.node({ kind: 'binary', left: expression, operator: '&&', right: this.parseEquality() });
    }
    return expression;
  }

  private parseEquality(): Expression {
    let expression = this.parseRelational();
    while (this.lookahead.kind === 'operator'
      && (this.lookahead.value === '===' || this.lookahead.value === '!==')) {
      const operator = this.lookahead.value;
      this.consume();
      expression = this.node({ kind: 'binary', left: expression, operator, right: this.parseRelational() });
    }
    return expression;
  }

  private parseRelational(): Expression {
    let expression = this.parseUnary();
    while (this.lookahead.kind === 'operator'
      && (this.lookahead.value === '<' || this.lookahead.value === '<='
        || this.lookahead.value === '>' || this.lookahead.value === '>=')) {
      const operator = this.lookahead.value;
      this.consume();
      expression = this.node({ kind: 'binary', left: expression, operator, right: this.parseUnary() });
    }
    return expression;
  }

  private parseUnary(): Expression {
    if (this.matchOperator('!')) {
      return this.node({ kind: 'not', operand: this.nested(() => this.parseUnary()) });
    }
    return this.parseMember();
  }

  private parseMember(): Expression {
    let expression = this.parsePrimary();
    while (true) {
      if (this.matchPunctuation('.')) {
        if (this.lookahead.kind !== 'identifier') {
          throw syntaxError('Property access requires an identifier', this.lookahead.position);
        }
        const property = this.lookahead;
        this.consume();
        expression = this.node({
          kind: 'member',
          object: expression,
          property: safeProperty(property.value, property.position),
        });
        continue;
      }
      if (this.matchPunctuation('[')) {
        const property = this.lookahead;
        if (property.kind !== 'number' && property.kind !== 'string') {
          throw syntaxError('Bracket access requires a string or non-negative integer literal', property.position);
        }
        this.consume();
        if (property.kind === 'number' && (!Number.isSafeInteger(property.value) || property.value < 0)) {
          throw syntaxError('Bracket index must be a non-negative safe integer', property.position);
        }
        this.expectPunctuation(']');
        expression = this.node({
          kind: 'member',
          object: expression,
          property: safeProperty(String(property.value), property.position),
        });
        continue;
      }
      return expression;
    }
  }

  private parsePrimary(): Expression {
    const token = this.lookahead;
    if (token.kind === 'number' || token.kind === 'string') {
      this.consume();
      return this.node({ kind: 'literal', value: token.value });
    }
    if (token.kind === 'identifier') {
      this.consume();
      if (token.value === 'true') return this.node({ kind: 'literal', value: true });
      if (token.value === 'false') return this.node({ kind: 'literal', value: false });
      if (token.value === 'null') return this.node({ kind: 'literal', value: null });
      if (!ROOT_NAME_SET.has(token.value)) {
        throw syntaxError(`Identifier ${JSON.stringify(token.value)} is not available`, token.position);
      }
      return this.node({ kind: 'root', name: token.value as RootName });
    }
    if (this.matchPunctuation('(')) {
      const expression = this.nested(() => this.parseOr());
      this.expectPunctuation(')');
      return expression;
    }
    throw syntaxError('Expected a literal, evaluation-data identifier, or parenthesized expression', token.position);
  }
}

type EvaluatedValue = JsonValue;

function readProperty(value: EvaluatedValue, property: string): EvaluatedValue {
  if (BLOCKED_PROPERTIES.has(property)) {
    throw new Error(`Property ${JSON.stringify(property)} is not available`);
  }
  if (Array.isArray(value)) {
    if (property === 'length') return value.length;
    if (!/^(?:0|[1-9]\d*)$/.test(property)) {
      throw new Error('Arrays expose only numeric indexes and length');
    }
    if (!Object.hasOwn(value, property)) {
      throw new Error(`Array index ${property} is not available`);
    }
    return value[Number(property)]!;
  }
  if (typeof value === 'string') {
    if (property === 'length') return value.length;
    if (!/^(?:0|[1-9]\d*)$/.test(property)) {
      throw new Error('Strings expose only numeric indexes and length');
    }
    if (Number(property) >= value.length) {
      throw new Error(`String index ${property} is not available`);
    }
    return value[Number(property)]!;
  }
  if (value !== null && typeof value === 'object') {
    if (!Object.hasOwn(value, property)) {
      throw new Error(`Property ${JSON.stringify(property)} is not available`);
    }
    return value[property]!;
  }
  throw new Error('Property access requires serialized object, array, or string data');
}

function compare(operator: ComparisonOperator, left: EvaluatedValue, right: EvaluatedValue): boolean {
  if (operator === '===') return left === right;
  if (operator === '!==') return left !== right;
  if (typeof left === 'number' && typeof right === 'number') {
    if (operator === '<') return left < right;
    if (operator === '<=') return left <= right;
    if (operator === '>') return left > right;
    return left >= right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    if (operator === '<') return left < right;
    if (operator === '<=') return left <= right;
    if (operator === '>') return left > right;
    return left >= right;
  }
  throw new Error('Relational comparisons require two numbers or two strings');
}

function evaluate(expression: Expression, data: RestrictedExpressionData): EvaluatedValue {
  switch (expression.kind) {
    case 'literal':
      return expression.value;
    case 'root':
      return data[expression.name];
    case 'member':
      return readProperty(evaluate(expression.object, data), expression.property);
    case 'not':
      return !evaluate(expression.operand, data);
    case 'binary': {
      const left = evaluate(expression.left, data);
      if (expression.operator === '&&') return left ? evaluate(expression.right, data) : left;
      if (expression.operator === '||') return left ? left : evaluate(expression.right, data);
      return compare(expression.operator, left, evaluate(expression.right, data));
    }
  }
}

function serializeData(data: RestrictedExpressionData): RestrictedExpressionData {
  const serialized = JSON.stringify(data);
  const parsed: unknown = JSON.parse(serialized);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Evaluation data did not serialize to an object');
  }
  return parsed as RestrictedExpressionData;
}

/**
 * Evaluates a deliberately small JavaScript-like assertion language.
 * Parsing rejects every construct outside the documented whitelist before any
 * evaluation occurs; a passing assertion must evaluate to the boolean `true`.
 */
export function evaluateRestrictedExpression(expression: string, data: RestrictedExpressionData): boolean {
  if (expression.length > MAX_EXPRESSION_LENGTH) {
    throw new Error(`Restricted expression exceeds ${MAX_EXPRESSION_LENGTH} characters`);
  }
  const parsedExpression = new Parser(expression).parse();
  return evaluate(parsedExpression, serializeData(data)) === true;
}
