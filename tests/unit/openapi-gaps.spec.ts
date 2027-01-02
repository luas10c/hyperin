import { describe, expect, it } from '@jest/globals'

import { schemaToOpenAPI } from '#/openapi/index'

// Importa o módulo para garantir execução das declarações @internal
import '#/openapi/openapi'

describe('schemaToOpenAPI string references', () => {
  it('returns string type for unregistered model names', () => {
    const result = schemaToOpenAPI('UnknownModel')
    expect(result).toEqual({ type: 'string' })
  })

  it('returns $ref when components option is enabled', () => {
    const registry = {
      modelRegistry: new Map([['User', { type: 'object' }]])
    }
    const result = schemaToOpenAPI('User', 'input', {
      modelRegistry: registry.modelRegistry,
      options: { components: true }
    })
    expect(result).toEqual({ $ref: '#/components/schemas/User' })
  })

  it('returns inline clone when components is disabled', () => {
    const result = schemaToOpenAPI('User', 'input', {
      modelRegistry: new Map([['User', { type: 'object', properties: {} }]]),
      options: {}
    })
    expect(result).toEqual({ type: 'object', properties: {} })
  })

  it('returns object for null/undefined/primitive inputs', () => {
    expect(schemaToOpenAPI(null)).toEqual({ type: 'object' })
    expect(schemaToOpenAPI(undefined)).toEqual({ type: 'object' })
    expect(schemaToOpenAPI(42)).toEqual({ type: 'object' })
    expect(schemaToOpenAPI(true)).toEqual({ type: 'object' })
  })
})
