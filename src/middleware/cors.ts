import type { Middleware } from '#/types'
import { appendVary } from '#/utils/vary'

type CorsOriginResolverResult = string | string[] | RegExp | boolean | undefined

type CorsOriginResolver = (
  origin: string | undefined
) => CorsOriginResolverResult | Promise<CorsOriginResolverResult>

export interface CorsOptions {
  /**
   * string     → fixed origin, e.g., 'http://example.com'
   * string[]   → list of allowed origins
   * RegExp     → tests the origin
   * true       → reflect the origin of the request
   * false      → disable CORS completely
   * function   → returns the allowed origin dynamically and may be async
   *
   * When `credentials: true`, prefer an explicit allowlist instead of `'*'`.
   */
  origin?: string | string[] | RegExp | boolean | CorsOriginResolver

  methods?: string | string[]
  allowedHeaders?: string | string[]
  exposedHeaders?: string | string[]
  /**
   * Enables `Access-Control-Allow-Credentials: true`.
   * Throws a `TypeError` when combined with `origin: '*'`.
   */
  credentials?: boolean
  maxAge?: number
  preflightContinue?: boolean
  optionsSuccessStatus?: number
}

const DEFAULT_CORS: Required<CorsOptions> = {
  origin: '*',
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
  allowedHeaders: '',
  exposedHeaders: '',
  credentials: false,
  maxAge: 0,
  preflightContinue: false,
  optionsSuccessStatus: 204
}

function toHeaderValue(v: string | string[]): string {
  return Array.isArray(v) ? v.join(', ') : v
}

function resolveOriginSync(
  origin: CorsOptions['origin'],
  reqOrigin: string | undefined
): string | false | Promise<string | false> {
  if (origin === '*') {
    return '*'
  }

  if (origin === false) {
    return false
  }

  if (origin === true) {
    return reqOrigin || '*'
  }

  if (typeof origin === 'string') {
    return reqOrigin === origin ? origin : false
  }

  if (origin instanceof RegExp) {
    return reqOrigin && origin.test(reqOrigin) ? reqOrigin : false
  }

  if (Array.isArray(origin)) {
    return reqOrigin
      && origin.some((o: RegExp | string) => (
        o instanceof RegExp ? o.test(reqOrigin) : o === reqOrigin
      ))
      ? reqOrigin
      : false
  }

  if (typeof origin === 'function') {
    const resolved = origin(reqOrigin)
    if (
      resolved !== null
      && typeof resolved === 'object'
      && typeof (resolved as PromiseLike<unknown>).then === 'function'
    ) {
      return (resolved as Promise<CorsOriginResolverResult>).then((value) =>
        resolveOriginSync(value, reqOrigin))
    }
    return resolveOriginSync(resolved as CorsOriginResolverResult, reqOrigin)
  }

  return false
}

function resolveAllowedOrigin(
  allowOrigin: string | false,
  credentials: boolean
): string | false {
  if (allowOrigin === false) return false
  if (credentials && allowOrigin === '*') return false
  return allowOrigin
}

export function cors(options: CorsOptions = {}): Middleware {
  const cfg = { ...DEFAULT_CORS, ...options }

  if (cfg.credentials && cfg.origin === '*') {
    throw new TypeError(
      'CORS: `origin: "*"` cannot be used with `credentials: true`. '
      + 'Specify an explicit origin allowlist, RegExp, resolver function, or `origin: true`.'
    )
  }

  const methods = toHeaderValue(cfg.methods)
  const exposed = toHeaderValue(cfg.exposedHeaders)
  const staticAllowedHeaders = cfg.allowedHeaders
    ? toHeaderValue(cfg.allowedHeaders)
    : ''
  const maxAgeHeader = cfg.maxAge ? String(cfg.maxAge) : ''

  const applyCors = (
    request: Parameters<Middleware>[0]['request'],
    response: Parameters<Middleware>[0]['response'],
    next: Parameters<Middleware>[0]['next'],
    resolvedOrigin: string | false
  ): void | Promise<void> => {
    const allowOrigin = resolveAllowedOrigin(
      resolvedOrigin,
      cfg.credentials
    )

    if (request.method === 'OPTIONS') {
      if (allowOrigin === false) {
        if (cfg.preflightContinue) return next()
        response.status(cfg.optionsSuccessStatus).send()
        return
      }

      response.header('Access-Control-Allow-Origin', allowOrigin)

      if (allowOrigin !== '*') {
        response.header(
          'Vary',
          appendVary(response.getHeader('Vary'), 'Origin')
        )
      }

      if (cfg.credentials) {
        response.header('Access-Control-Allow-Credentials', 'true')
      }

      response.header('Access-Control-Allow-Methods', methods)

      const allowedHeaders = staticAllowedHeaders
        || (request.headers['access-control-request-headers'] as
        | string
        | undefined)
      || ''

      if (allowedHeaders) {
        response.header('Access-Control-Allow-Headers', allowedHeaders)
        if (!staticAllowedHeaders) {
          const vary = response.getHeader('Vary')
          response.header(
            'Vary',
            appendVary(vary, 'Access-Control-Request-Headers')
          )
        }
      }

      if (maxAgeHeader) {
        response.header('Access-Control-Max-Age', maxAgeHeader)
      }

      if (cfg.preflightContinue) {
        return next()
      }

      response.status(cfg.optionsSuccessStatus).send()
      return
    }

    if (allowOrigin === false) {
      return next()
    }

    response.header('Access-Control-Allow-Origin', allowOrigin)

    if (allowOrigin !== '*') {
      response.header('Vary', appendVary(response.getHeader('Vary'), 'Origin'))
    }

    if (cfg.credentials) {
      response.header('Access-Control-Allow-Credentials', 'true')
    }

    if (exposed) {
      response.header('Access-Control-Expose-Headers', exposed)
    }

    return next()
  }

  return ({ request, response, next }) => {
    const reqOrigin = request.headers['origin'] as string | undefined
    const resolved = resolveOriginSync(cfg.origin, reqOrigin)

    if (
      resolved !== null
      && typeof resolved === 'object'
      && typeof (resolved as PromiseLike<unknown>).then === 'function'
    ) {
      return (resolved as Promise<string | false>).then((value) =>
        applyCors(request, response, next, value))
    }

    return applyCors(request, response, next, resolved as string | false)
  }
}
