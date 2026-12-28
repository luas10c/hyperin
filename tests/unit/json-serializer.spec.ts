import { describe, expect, it } from '@jest/globals'
import request from 'supertest'

import { hyperin } from '#/instance'
import {
  compileJsonSerializer,
  compileResponseSerializers,
  escapeJsonString
} from '#/utils/json-serializer'

describe('compiled json serializer', () => {
  it('escapes plain and special JSON strings identically to JSON.stringify', () => {
    expect(escapeJsonString('hello')).toBe('"hello"')
    expect(escapeJsonString('say "hi"\\n\n\t')).toBe(
      JSON.stringify('say "hi"\\n\n\t')
    )
  })

  it('serializes objects, nested objects, arrays, and optional fields identically to JSON.stringify', () => {
    const schema = {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        name: { type: 'string' },
        active: { type: 'boolean' },
        score: { type: 'number' },
        bio: { type: ['string', 'null'] },
        optional: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        profile: {
          type: 'object',
          properties: {
            role: { type: 'string' },
            verified: { type: 'boolean' }
          }
        }
      }
    }

    const serialize = compileJsonSerializer(schema)
    expect(serialize).not.toBeNull()

    const payload = {
      id: 42,
      name: 'Ada "Lovelace"',
      active: true,
      score: 99.5,
      bio: null,
      optional: undefined,
      tags: ['math', 'code\nline'],
      profile: { role: 'admin', verified: false }
    }

    expect(serialize!(payload)).toBe(JSON.stringify(payload))
  })

  it('handles NaN and Infinity numbers identically to JSON.stringify', () => {
    const serialize = compileJsonSerializer({
      type: 'object',
      properties: {
        a: { type: 'number' },
        b: { type: 'number' }
      }
    })

    const payload = { a: Number.NaN, b: Number.POSITIVE_INFINITY }
    expect(serialize!(payload)).toBe(JSON.stringify(payload))
  })

  it('returns null for unsupported or empty schemas', () => {
    expect(compileJsonSerializer(null)).toBeNull()
    expect(compileJsonSerializer({ type: 'string' })).toBeNull()
    expect(compileJsonSerializer({ type: 'object', properties: {} })).toBeNull()
    expect(compileJsonSerializer({ type: 'object', additionalProperties: true, properties: { a: { type: 'string' } } })).toBeNull()
  })

  it('compiles OpenAPI response schemas keyed by status code', () => {
    const map = compileResponseSerializers({
      '200': {
        description: 'OK',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                ok: { type: 'boolean' },
                count: { type: 'integer' }
              }
            }
          }
        }
      },
      '404': {
        description: 'Not found'
      }
    })

    expect(map).not.toBeNull()
    expect(map!.has(200)).toBe(true)
    expect(map!.has(404)).toBe(false)
    expect(map!.get(200)!({ ok: true, count: 3 })).toBe('{"ok":true,"count":3}')
  })

  it('uses compiled serializer automatically in route responses option', async () => {
    const app = hyperin()
    app.get(
      '/user',
      ({ response }) => {
        response.json({ id: 7, name: 'Luciano', active: true })
      },
      {
        responses: {
          200: {
            description: 'User',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'integer' },
                    name: { type: 'string' },
                    active: { type: 'boolean' }
                  }
                }
              }
            }
          }
        }
      }
    )

    const res = await request(app).get('/user')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ id: 7, name: 'Luciano', active: true })
  })
})
