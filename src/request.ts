import { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import type { ParsedUrlQuery } from 'node:querystring'

import { normalizeIp } from '#/utils/trust-proxy'
import { isUnsafePropertyKey } from '#/utils/sanitize'

export type RequestParams = Record<string, unknown>
export type RequestQuery = ParsedUrlQuery | Record<string, unknown>
export type RequestFiles = Record<string, unknown>
export type RequestBody =
  | Record<string, string>
  | Record<string, unknown>
  | Record<string, string | string[]>
  | string
  | undefined

type RequestWithFields = IncomingMessage & {
  _parsedUrl?: URL | null
  _path?: string | null
  _query?: RequestQuery | null
  _rawQuery?: string | null
  _abortController?: AbortController | null
  _abortListening?: boolean
  _abortReason?: unknown
  _params?: RequestParams
  _body?: unknown
  _files?: RequestFiles
  _cookies?: Record<string, string>
  _signedCookies?: Record<string, string>
  _locals?: Record<string, unknown>
}

function initRequestFields(request: RequestWithFields): void {
  if (request._path === undefined) {
    request._parsedUrl = null
    request._path = null
    request._query = null
    request._rawQuery = null
    request._abortController = null
    request._abortListening = false
  }
}

export function attachRequestMethods(request: IncomingMessage): Request {
  Object.setPrototypeOf(request, Request.prototype)
  initRequestFields(request)
  return request as Request
}

export class Request<
  TBody = RequestBody,
  TParams extends RequestParams = RequestParams,
  TQuery extends RequestQuery = RequestQuery,
  TFiles extends RequestFiles = RequestFiles
> extends IncomingMessage {
  static #extractPathname(rawUrl: string): string {
    /* istanbul ignore next */
    if (!rawUrl) return '/'

    let pathStart = 0

    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      const authorityStart = rawUrl.indexOf('//')
      const firstSlash = rawUrl.indexOf('/', authorityStart + 2)

      if (firstSlash === -1) return '/'
      pathStart = firstSlash
    }

    let pathEnd = rawUrl.length
    const queryStart = rawUrl.indexOf('?', pathStart)
    if (queryStart !== -1 && queryStart < pathEnd) pathEnd = queryStart

    const hashStart = rawUrl.indexOf('#', pathStart)
    if (hashStart !== -1 && hashStart < pathEnd) pathEnd = hashStart

    const pathname = rawUrl.slice(pathStart, pathEnd)
    if (!pathname) return '/'
    return pathname.charCodeAt(0) === 47 ? pathname : `/${pathname}`
  }

  static #decodeQueryComponent(value: string): string {
    const normalized = value.includes('+') ? value.replace(/\+/g, ' ') : value

    try {
      return decodeURIComponent(normalized)
    } catch {
      return normalized
    }
  }

  static #parseQueryString(query: string): ParsedUrlQuery {
    const parsed: ParsedUrlQuery = {}
    let index = 0

    while (index < query.length) {
      let separator = query.indexOf('&', index)
      if (separator === -1) separator = query.length

      if (separator > index) {
        const entry = query.slice(index, separator)
        const equals = entry.indexOf('=')
        const rawKey = equals === -1 ? entry : entry.slice(0, equals)

        if (rawKey) {
          const key = Request.#decodeQueryComponent(rawKey)
          if (isUnsafePropertyKey(key)) {
            index = separator + 1
            continue
          }
          const value
            = equals === -1
              ? ''
              : Request.#decodeQueryComponent(entry.slice(equals + 1))
          const current = parsed[key]

          if (current === undefined) {
            parsed[key] = value
          } else if (Array.isArray(current)) {
            current.push(value)
          } else {
            parsed[key] = [current, value]
          }
        }
      }

      index = separator + 1
    }

    return parsed
  }

  declare _parsedUrl: URL | null
  declare _path: string | null
  declare _query: TQuery | null
  declare _rawQuery: string | null
  declare _abortController: AbortController | null
  declare _abortListening: boolean
  declare _abortReason?: unknown
  declare _params?: TParams
  declare _body?: TBody
  declare _files?: TFiles
  declare _cookies?: Record<string, string>
  declare _signedCookies?: Record<string, string>
  declare _locals?: Record<string, unknown>

  constructor(socket: Socket) {
    super(socket)
    this._parsedUrl = null
    this._path = null
    this._query = null
    this._rawQuery = null
    this._abortController = null
    this._abortListening = false
  }

  /** Parsed route params e.g. /users/:id -> req.params.id */
  get params(): TParams {
    return (this._params ??= {} as TParams)
  }

  set params(value: TParams) {
    this._params = value
  }

  /** Parsed body (requires json middleware) */
  get body(): TBody {
    return this._body as TBody
  }

  set body(value: TBody) {
    this._body = value
  }

  /** Uploaded files (requires multipart middleware) */
  get files(): TFiles {
    return (this._files ??= {} as TFiles)
  }

  set files(value: TFiles) {
    this._files = value
  }

  /** Parsed cookies (requires cookies middleware) */
  get cookies(): Record<string, string> {
    return (this._cookies ??= {})
  }

  set cookies(value: Record<string, string>) {
    this._cookies = value
  }

  /** Parsed and verified signed cookies (requires cookies middleware) */
  get signedCookies(): Record<string, string> {
    return (this._signedCookies ??= {})
  }

  set signedCookies(value: Record<string, string>) {
    this._signedCookies = value
  }

  /** Custom state bag for middleware communication */
  get locals(): Record<string, unknown> {
    return (this._locals ??= {})
  }

  set locals(value: Record<string, unknown>) {
    this._locals = value
  }

  get parsedUrl(): URL {
    if (!this._parsedUrl) {
      this._parsedUrl = new URL(
        this.url || '/',
        `http://${this.headers.host || 'localhost'}`
      )
    }
    return this._parsedUrl
  }

  get abortSignal(): AbortSignal {
    if (!this._abortController) {
      this._abortController = new AbortController()
      if (this._abortReason !== undefined) {
        this._abortController.abort(this._abortReason)
      }
    }

    if (!this._abortListening) {
      this._abortListening = true
      this.once('aborted', () => {
        this.abort(new Error('Request aborted'))
      })
    }

    return this._abortController.signal
  }

  abort(reason?: unknown): void {
    this._abortReason = reason
    if (this._abortController && !this._abortController.signal.aborted) {
      this._abortController.abort(reason)
    }
  }

  get query(): TQuery {
    if (this._query == null) {
      this._query = (
        this._rawQuery ? Request.#parseQueryString(this._rawQuery) : {}
      ) as TQuery
    }

    return this._query
  }

  set query(value: TQuery) {
    this._query = value
    this._rawQuery = null
  }

  setParsedTarget(path: string | null, rawQuery: string | null): void {
    this._path = path
    this._query = null
    this._rawQuery = rawQuery
  }

  resetParsedUrl(): void {
    this._parsedUrl = null
    this._path = null
    this._query = null
    this._rawQuery = null
  }

  get path(): string {
    if (this._path == null) {
      this._path = Request.#extractPathname(this.url || '/')
    }

    return this._path
  }

  get ipAddress(): string {
    // Peek at `_locals` directly to avoid allocating a locals bag
    // when nobody set one (the common case when trust proxy is disabled).
    const locals = this._locals as
      | { trustedClientIp?: string }
      | undefined

    return (
      locals?.trustedClientIp ?? normalizeIp(this.socket?.remoteAddress) ?? ''
    )
  }

  get(header: string): string | string[] | undefined {
    return this.headers[header.toLowerCase()]
  }

  is(type: string): boolean {
    const contentType = this.headers['content-type'] || ''
    return contentType.includes(type)
  }
}
