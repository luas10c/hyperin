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
  _hyperinParsedUrl?: URL | null
  _hyperinPath?: string | null
  _hyperinQuery?: RequestQuery | null
  _hyperinRawQuery?: string | null
  _hyperinAbortController?: AbortController | null
  _hyperinAbortListening?: boolean
  _hyperinAbortReason?: unknown
  _hyperinParams?: RequestParams
  _hyperinBody?: unknown
  _hyperinFiles?: RequestFiles
  _hyperinCookies?: Record<string, string>
  _hyperinSignedCookies?: Record<string, string>
  _hyperinLocals?: Record<string, unknown>
}

function initRequestFields(request: RequestWithFields): void {
  if (request._hyperinPath === undefined) {
    request._hyperinParsedUrl = null
    request._hyperinPath = null
    request._hyperinQuery = null
    request._hyperinRawQuery = null
    request._hyperinAbortController = null
    request._hyperinAbortListening = false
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

  declare _hyperinParsedUrl: URL | null
  declare _hyperinPath: string | null
  declare _hyperinQuery: TQuery | null
  declare _hyperinRawQuery: string | null
  declare _hyperinAbortController: AbortController | null
  declare _hyperinAbortListening: boolean
  declare _hyperinAbortReason?: unknown
  declare _hyperinParams?: TParams
  declare _hyperinBody?: TBody
  declare _hyperinFiles?: TFiles
  declare _hyperinCookies?: Record<string, string>
  declare _hyperinSignedCookies?: Record<string, string>
  declare _hyperinLocals?: Record<string, unknown>

  constructor(socket: Socket) {
    super(socket)
    this._hyperinParsedUrl = null
    this._hyperinPath = null
    this._hyperinQuery = null
    this._hyperinRawQuery = null
    this._hyperinAbortController = null
    this._hyperinAbortListening = false
  }

  /** Parsed route params e.g. /users/:id -> req.params.id */
  get params(): TParams {
    return (this._hyperinParams ??= {} as TParams)
  }

  set params(value: TParams) {
    this._hyperinParams = value
  }

  /** Parsed body (requires json middleware) */
  get body(): TBody {
    return this._hyperinBody as TBody
  }

  set body(value: TBody) {
    this._hyperinBody = value
  }

  /** Uploaded files (requires multipart middleware) */
  get files(): TFiles {
    return (this._hyperinFiles ??= {} as TFiles)
  }

  set files(value: TFiles) {
    this._hyperinFiles = value
  }

  /** Parsed cookies (requires cookies middleware) */
  get cookies(): Record<string, string> {
    return (this._hyperinCookies ??= {})
  }

  set cookies(value: Record<string, string>) {
    this._hyperinCookies = value
  }

  /** Parsed and verified signed cookies (requires cookies middleware) */
  get signedCookies(): Record<string, string> {
    return (this._hyperinSignedCookies ??= {})
  }

  set signedCookies(value: Record<string, string>) {
    this._hyperinSignedCookies = value
  }

  /** Custom state bag for middleware communication */
  get locals(): Record<string, unknown> {
    return (this._hyperinLocals ??= {})
  }

  set locals(value: Record<string, unknown>) {
    this._hyperinLocals = value
  }

  get parsedUrl(): URL {
    if (!this._hyperinParsedUrl) {
      this._hyperinParsedUrl = new URL(
        this.url || '/',
        `http://${this.headers.host || 'localhost'}`
      )
    }
    return this._hyperinParsedUrl
  }

  get abortSignal(): AbortSignal {
    if (!this._hyperinAbortController) {
      this._hyperinAbortController = new AbortController()
      if (this._hyperinAbortReason !== undefined) {
        this._hyperinAbortController.abort(this._hyperinAbortReason)
      }
    }

    if (!this._hyperinAbortListening) {
      this._hyperinAbortListening = true
      this.once('aborted', () => {
        this.abort(new Error('Request aborted'))
      })
    }

    return this._hyperinAbortController.signal
  }

  abort(reason?: unknown): void {
    this._hyperinAbortReason = reason
    if (this._hyperinAbortController && !this._hyperinAbortController.signal.aborted) {
      this._hyperinAbortController.abort(reason)
    }
  }

  get query(): TQuery {
    if (this._hyperinQuery == null) {
      this._hyperinQuery = (
        this._hyperinRawQuery ? Request.#parseQueryString(this._hyperinRawQuery) : {}
      ) as TQuery
    }

    return this._hyperinQuery
  }

  set query(value: TQuery) {
    this._hyperinQuery = value
    this._hyperinRawQuery = null
  }

  setParsedTarget(path: string | null, rawQuery: string | null): void {
    this._hyperinPath = path
    this._hyperinQuery = null
    this._hyperinRawQuery = rawQuery
  }

  resetParsedUrl(): void {
    this._hyperinParsedUrl = null
    this._hyperinPath = null
    this._hyperinQuery = null
    this._hyperinRawQuery = null
  }

  get path(): string {
    if (this._hyperinPath == null) {
      this._hyperinPath = Request.#extractPathname(this.url || '/')
    }

    return this._hyperinPath
  }

  get ipAddress(): string {
    // Peek at `_hyperinLocals` directly to avoid allocating a locals bag
    // when nobody set one (the common case when trust proxy is disabled).
    const locals = this._hyperinLocals as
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
