# `@acl/evaluators`

## Restricted `custom-js` assertions

The `custom-js` assertion type is retained for task-file compatibility, but its
`expression` is a deliberately restricted JavaScript-like expression. The
evaluator parses the expression itself and never passes it to a JavaScript
engine, Node VM, function constructor, or child process.

Expressions may use:

- string, finite number, boolean, and `null` literals;
- the serialized evaluation-data roots `finalResponse`, `finalState`,
  `selectedTools`, `toolArguments`, and `toolResults`;
- own-property access with `.` or a literal string/non-negative integer in
  brackets; arrays and strings additionally expose numeric indexes and
  `length`;
- parentheses, logical NOT (`!`), AND (`&&`), and OR (`||`);
- strict equality (`===`, `!==`) and relational comparisons (`<`, `<=`, `>`,
  `>=`). Relational operands must both be numbers or both be strings.

For example:

```json
{
  "type": "custom-js",
  "expression": "toolResults[0].result.approved === true && finalState.status !== 'blocked'"
}
```

An assertion passes only when the complete expression evaluates to the boolean
`true`. Calls, constructors, assignments, functions, dynamic bracket keys,
arithmetic, globals, and prototype access are not part of the language.
`constructor`, `prototype`, and `__proto__` are rejected as property names,
including escaped or bracketed forms.

Malformed or unsupported expressions, unavailable property access, mixed-type
relational comparisons, and expressions over the character/token/nesting
limits fail closed as a failed `custom-js` assertion.
