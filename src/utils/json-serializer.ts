export type JsonSerializer = (value: unknown) => string

interface JsonSchemaLike {
  type?: string | string[]
  properties?: Record<string, JsonSchemaLike>
  required?: string[]
  items?: JsonSchemaLike
  nullable?: boolean
  additionalProperties?: boolean | JsonSchemaLike
}

interface ResponseSchemaEntry {
  schema?: JsonSchemaLike
  content?: Record<string, { schema?: JsonSchemaLike } | undefined>
}

const NEEDS_ESCAPE_REGEX = /["\\\u0000-\u001f]/ // eslint-disable-line no-control-regex

export function escapeJsonString(value: string): string {
  const len = value.length
  if (len < 42) {
    for (let i = 0; i < len; i++) {
      const code = value.charCodeAt(i)
      if (code < 32 || code === 34 || code === 92) {
        return JSON.stringify(value)
      }
    }
    return `"${value}"`
  }
  return NEEDS_ESCAPE_REGEX.test(value) ? JSON.stringify(value) : `"${value}"`
}

function isPlainJsonSchema(value: unknown): value is JsonSchemaLike {
  return (
    value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && ('type' in value || 'properties' in value || 'items' in value)
  )
}

function extractSchema(entry: unknown): JsonSchemaLike | null {
  if (!entry || typeof entry !== 'object') return null

  const candidate = entry as ResponseSchemaEntry
  const mediaSchema = candidate.content?.['application/json']?.schema
  if (isPlainJsonSchema(mediaSchema)) return mediaSchema

  if (isPlainJsonSchema(candidate.schema)) return candidate.schema
  if (isPlainJsonSchema(entry)) return entry

  return null
}

function resolvePrimaryType(schema: JsonSchemaLike): {
  type: string | null
  nullable: boolean
} {
  let nullable = schema.nullable === true

  if (Array.isArray(schema.type)) {
    let primary: string | null = null
    for (const item of schema.type) {
      if (item === 'null') {
        nullable = true
      } else if (primary === null) {
        primary = item
      } else {
        return { type: null, nullable }
      }
    }
    return { type: primary, nullable }
  }

  if (typeof schema.type === 'string') {
    return { type: schema.type, nullable }
  }

  if (schema.properties) return { type: 'object', nullable }
  if (schema.items) return { type: 'array', nullable }

  return { type: null, nullable }
}

function compileInlineSerializer(
  schema: JsonSchemaLike,
  expr: string,
  statements: string[],
  outVar: string,
  state: { id: number },
  depth: number
): void {
  if (depth > 16) {
    statements.push(`${outVar} += json(${expr})`)
    return
  }

  const { type, nullable } = resolvePrimaryType(schema)

  if (nullable) {
    statements.push(`if (${expr} === null) { ${outVar} += 'null' } else {`)
  }

  switch (type) {
    case 'string':
      statements.push(
        `${outVar} += typeof ${expr} === 'string' ? esc(${expr}) : json(${expr})`
      )
      break
    case 'number':
    case 'integer':
      statements.push(
        `${outVar} += (typeof ${expr} === 'number' && Number.isFinite(${expr})) ? ${expr} : json(${expr})`
      )
      break
    case 'boolean':
      statements.push(
        `${outVar} += typeof ${expr} === 'boolean' ? (${expr} ? 'true' : 'false') : json(${expr})`
      )
      break
    case 'null':
      statements.push(`${outVar} += ${expr} === null ? 'null' : json(${expr})`)
      break
    case 'array': {
      if (!schema.items) {
        statements.push(`${outVar} += json(${expr})`)
        break
      }
      const id = state.id++
      const arr = `a${id}`
      const idx = `i${id}`
      const len = `l${id}`
      const item = `t${id}`
      statements.push(
        `const ${arr} = ${expr}`,
        `if (Array.isArray(${arr})) {`,
        `  ${outVar} += '['`,
        `  const ${len} = ${arr}.length`,
        `  for (let ${idx} = 0; ${idx} < ${len}; ${idx}++) {`,
        `    if (${idx} > 0) ${outVar} += ','`,
        `    const ${item} = ${arr}[${idx}]`
      )
      compileInlineSerializer(schema.items, item, statements, outVar, state, depth + 1)
      statements.push(
        `  }`,
        `  ${outVar} += ']'`,
        `} else { ${outVar} += json(${arr}) }`
      )
      break
    }
    case 'object': {
      const properties = schema.properties
      if (
        !properties
        || schema.additionalProperties === true
        || typeof schema.additionalProperties === 'object'
      ) {
        statements.push(`${outVar} += json(${expr})`)
        break
      }

      const entries = Object.entries(properties)
      if (entries.length === 0) {
        statements.push(`${outVar} += json(${expr})`)
        break
      }

      const id = state.id++
      const obj = `v${id}`
      const comma = `c${id}`
      statements.push(
        `const ${obj} = ${expr}`,
        `if (${obj} !== null && typeof ${obj} === 'object' && !Array.isArray(${obj})) {`,
        `  ${outVar} += '{'`,
        `  let ${comma} = false`
      )

      for (const [key, propSchema] of entries) {
        const val = `p${state.id++}`
        const keyLiteral = JSON.stringify(`${JSON.stringify(key)}:`)
        statements.push(
          `  const ${val} = ${obj}[${JSON.stringify(key)}]`,
          `  if (${val} !== undefined) {`,
          `    if (${comma}) ${outVar} += ','`,
          `    ${comma} = true`,
          `    ${outVar} += ${keyLiteral}`
        )
        compileInlineSerializer(propSchema, val, statements, outVar, state, depth + 1)
        statements.push(`  }`)
      }

      statements.push(
        `  ${outVar} += '}'`,
        `} else { ${outVar} += json(${obj}) }`
      )
      break
    }
    default:
      statements.push(`${outVar} += json(${expr})`)
  }

  if (nullable) {
    statements.push(`}`)
  }
}

function compileRequiredExpr(
  schema: JsonSchemaLike,
  expr: string,
  depth: number
): string | null {
  if (depth > 8) return null
  const { type, nullable } = resolvePrimaryType(schema)
  if (nullable) return null

  switch (type) {
    case 'string':
      return `esc(${expr})`
    case 'number':
    case 'integer':
      return `(Number.isFinite(${expr}) ? ${expr} : json(${expr}))`
    case 'boolean':
      return `(${expr} ? 'true' : 'false')`
    case 'null':
      return `'null'`
    case 'array':
      return `json(${expr})`
    default:
      return null
  }
}

export function compileJsonSerializer(schema: unknown): JsonSerializer | null {
  if (!isPlainJsonSchema(schema)) return null

  const { type } = resolvePrimaryType(schema)
  if (type !== 'object' && type !== 'array') return null

  // Ultra-fast single-expression path when every property on the root object
  // is required and has a primitive/array type (matches fast-json-stringify).
  if (
    type === 'object'
    && schema.properties
    && schema.additionalProperties !== true
    && typeof schema.additionalProperties !== 'object'
    && Array.isArray(schema.required)
  ) {
    const entries = Object.entries(schema.properties)
    const requiredSet = new Set(schema.required)
    if (
      entries.length > 0
      && entries.every(([key]) => requiredSet.has(key))
    ) {
      const chunks: string[] = []
      let allSupported = true
      for (let i = 0; i < entries.length; i++) {
        const [key, propSchema] = entries[i]!
        const propAccess = `v[${JSON.stringify(key)}]`
        const propExpr = compileRequiredExpr(propSchema, propAccess, 1)
        if (propExpr === null) {
          allSupported = false
          break
        }
        const prefix = i === 0 ? `{${JSON.stringify(key)}:` : `,${JSON.stringify(key)}:`
        chunks.push(`${JSON.stringify(prefix)} + ${propExpr}`)
      }
      if (allSupported) {
        const expr = `${chunks.join(' + ')} + '}'`
        try {
          const factory = new Function(
            'esc',
            'json',
            `return function serialize(v) { return ${expr} }`
          ) as (
            esc: typeof escapeJsonString,
            json: typeof JSON.stringify
          ) => JsonSerializer
          return factory(escapeJsonString, JSON.stringify)
        } catch {
          return null
        }
      }
    }
  }

  const statements: string[] = [`let out = ''`]
  compileInlineSerializer(schema, 'v', statements, 'out', { id: 0 }, 0)
  if (statements.length === 2 && statements[1] === 'out += json(v)') {
    return null
  }
  statements.push(`return out`)

  try {
    const factory = new Function(
      'esc',
      'json',
      `return function serialize(v) {\n${statements.join('\n')}\n}`
    ) as (
      esc: typeof escapeJsonString,
      json: typeof JSON.stringify
    ) => JsonSerializer

    return factory(escapeJsonString, JSON.stringify)
  } catch {
    return null
  }
}

export function compileResponseSerializers(
  responses: Record<string, unknown> | undefined
): Map<number, JsonSerializer> | null {
  if (!responses || typeof responses !== 'object') return null

  let compiled: Map<number, JsonSerializer> | null = null

  for (const [statusKey, entry] of Object.entries(responses)) {
    if (!/^\d{3}$/.test(statusKey)) continue
    const schema = extractSchema(entry)
    if (!schema) continue

    const serializer = compileJsonSerializer(schema)
    if (!serializer) continue

    compiled ??= new Map<number, JsonSerializer>()
    compiled.set(Number(statusKey), serializer)
  }

  return compiled
}
