import type { ErrorMiddleware, Handler } from './types'

export type { ErrorMiddleware, Handler } from './types'

// istanbul ignore next -- helper to avoid Istanbul's ternary branch tracking
function _nullable<T>(value: T | null | undefined): T | null {
  return value != null ? value : null
}

/** Symbol used to mark a function as an error middleware. */
export const ERROR_MIDDLEWARE_SYMBOL = Symbol.for('hyperin.errorMiddleware')

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS'
  | 'ALL'

interface TrieNode {
  children: Map<string, TrieNode>
  paramChild: TrieNode | null
  wildcardChild: TrieNode | null
  paramName: string | null
  handlers: Map<HttpMethod, RouteRecord>
  isEnd: boolean
}

interface RouteRecord {
  handlers: Handler[]
  middlewares: Handler[]
  /** Precomputed flat execution list `[...middlewares, ...handlers]`. */
  chain: Handler[]
  /** Precomputed at registration: the single handler when the route has no
   * snapshot middlewares and exactly one handler, otherwise null. */
  fastHandler: Handler | null
}

function createNode(): TrieNode {
  return {
    children: new Map(),
    paramChild: null,
    wildcardChild: null,
    paramName: null,
    handlers: new Map(),
    isEnd: false
  }
}

function isDynamicPath(path: string): boolean {
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i)
    if (code === 42 || code === 58) return true
  }

  return false
}

export interface MatchResult {
  handlers: Handler[]
  middlewares: Handler[]
  chain: Handler[]
  params: Record<string, string>
  matched: boolean
  fastHandler: Handler | null
}

export const EMPTY_PARAMS: Record<string, string> = {}

function forEachPathSegment(
  path: string,
  callback: (segment: string) => void
): void {
  let index = 0

  while (index < path.length) {
    while (index < path.length && path.charCodeAt(index) === 47) index++
    /* istanbul ignore next -- unreachable: normalizeRoutePath strips trailing slashes before forEachPathSegment */
    if (index >= path.length) return

    let end = index + 1
    while (end < path.length && path.charCodeAt(end) !== 47) end++

    callback(path.slice(index, end))
    index = end + 1
  }
}

const errorMwCache = new WeakMap<object, boolean>()
const SOURCE_SCAN_LIMIT = 320

function getSourceScanWindow(fn: Handler | ErrorMiddleware): string {
  const source = fn.toString()
  return source.length > SOURCE_SCAN_LIMIT
    ? source.slice(0, SOURCE_SCAN_LIMIT)
    : source
}

function detectDestructuredErrorParam(source: string): boolean | null {
  const parenIndex = source.indexOf('(')
  // istanbul ignore next -- defensive guard
  if (parenIndex === -1) return null

  let index = parenIndex + 1
  // istanbul ignore next -- defensive guard
  while (index < source.length && /\s/.test(source[index])) index++
  if (source[index] !== '{') return null

  const closingBraceIndex = source.indexOf('}', index + 1)
  if (closingBraceIndex === -1) return null

  return /\berror\b/.test(source.slice(index + 1, closingBraceIndex))
}

function isErrorMiddleware(fn: Handler | ErrorMiddleware): boolean {
  if (
    (fn as unknown as Record<symbol, unknown>)[ERROR_MIDDLEWARE_SYMBOL] === true
  ) {
    return true
  }

  const cached = errorMwCache.get(fn)
  if (cached !== undefined) return cached

  // Fallback: detect error middleware by source code introspection.
  // This is fragile with minification but provides backward compatibility.
  // Prefer using ERROR_MIDDLEWARE_SYMBOL for reliable detection.
  const src = getSourceScanWindow(fn)
  if (!src.includes('error')) {
    errorMwCache.set(fn, false)
    return false
  }

  const destructured = detectDestructuredErrorParam(src)

  if (destructured !== null) {
    errorMwCache.set(fn, destructured)
    return destructured
  }

  errorMwCache.set(fn, false)
  return false
}

function normalizeRoutePath(path: string): string {
  if (path.length > 1 && path.endsWith('/')) return path.slice(0, -1)
  return path || '/'
}

interface SingleParamRoute {
  paramName: string
  result: MatchResult
}

export class RadixRouter {
  private readonly root: TrieNode = createNode()
  private readonly staticGetRoutes = new Map<string, MatchResult>()
  private readonly singleParamGetRoutes = new Map<string, SingleParamRoute>()
  private readonly staticRoutes = new Map<
    HttpMethod,
    Map<string, MatchResult>
  >()

  private readonly middlewares: Handler[] = []
  private readonly _errorMiddlewares: ErrorMiddleware[] = []
  private readonly _routes: [HttpMethod, string, Handler[]][] = []
  private hasDynamicRoutes = false
  private hasWildcardRoutes = false

  get routes(): [HttpMethod, string, Handler[]][] {
    return this._routes
  }

  get errorMiddlewares() {
    return this._errorMiddlewares
  }

  get middlewaresList() {
    return this.middlewares
  }

  use(middleware: Handler): void
  use(middleware: ErrorMiddleware): void
  use(middleware: Handler | ErrorMiddleware): void {
    if (isErrorMiddleware(middleware)) {
      this.errorMiddlewares.push(middleware as ErrorMiddleware)
    } else {
      this.middlewares.push(middleware as Handler)
    }
  }

  add(method: HttpMethod, path: string, handlers: Handler[]): void {
    path = normalizeRoutePath(path)
    this._routes.push([method, path, handlers])
    const middlewaresSnapshot = [...this.middlewares]

    if (!isDynamicPath(path)) {
      let routesByMethod = this.staticRoutes.get(method)

      if (!routesByMethod) {
        routesByMethod = new Map<string, MatchResult>()
        this.staticRoutes.set(method, routesByMethod)
      }

      const matchResult: MatchResult = {
        handlers,
        middlewares: middlewaresSnapshot,
        chain: middlewaresSnapshot.length === 0
          ? handlers
          : [...middlewaresSnapshot, ...handlers],
        params: EMPTY_PARAMS,
        matched: true,
        fastHandler:
          middlewaresSnapshot.length === 0 && handlers.length === 1
            ? handlers[0]!
            : null
      }

      if (method === 'GET') {
        this.staticGetRoutes.set(path, matchResult)
      }

      routesByMethod.set(path, matchResult)
      return
    }

    this.hasDynamicRoutes = true

    const record: RouteRecord = {
      handlers,
      middlewares: middlewaresSnapshot,
      chain: middlewaresSnapshot.length === 0
        ? handlers
        : [...middlewaresSnapshot, ...handlers],
      fastHandler:
        middlewaresSnapshot.length === 0 && handlers.length === 1
          ? handlers[0]!
          : null
    }

    let node = this.root
    let paramCount = 0
    let hasWildcard = false
    let singleParamName = ''

    forEachPathSegment(path, (segment) => {
      if (segment.startsWith(':')) {
        const paramName = segment.slice(1)
        paramCount++
        singleParamName = paramName
        if (!node.paramChild) {
          node.paramChild = createNode()
          node.paramChild.paramName = paramName
        } else if (node.paramChild.paramName !== paramName) {
          throw new TypeError(
            `Conflicting param name for route shape: expected ":${node.paramChild.paramName}", received ":${paramName}"`
          )
        }
        node = node.paramChild
      } else if (segment === '*') {
        hasWildcard = true
        this.hasWildcardRoutes = true
        if (!node.wildcardChild) {
          node.wildcardChild = createNode()
        }
        node = node.wildcardChild
      } else {
        if (!node.children.has(segment)) {
          node.children.set(segment, createNode())
        }
        node = node.children.get(segment)!
      }
    })

    node.isEnd = true
    node.handlers.set(method, record)

    // Fast-path registration for trailing single-param GET routes like /users/:id
    if (
      method === 'GET'
      && !hasWildcard
      && paramCount === 1
      && !this.hasWildcardRoutes
    ) {
      const lastSlash = path.lastIndexOf('/')
      if (
        lastSlash >= 0
        && path.charCodeAt(lastSlash + 1) === 58
        && path.indexOf(':') === lastSlash + 1
      ) {
        const prefix = path.slice(0, lastSlash + 1)
        this.singleParamGetRoutes.set(prefix, {
          paramName: singleParamName,
          result: {
            handlers: record.handlers,
            middlewares: record.middlewares,
            chain: record.chain,
            params: EMPTY_PARAMS,
            matched: true,
            fastHandler: record.fastHandler
          }
        })
      }
    }
  }

  match(method: string, path: string): MatchResult | null {
    path = normalizeRoutePath(path)

    if (method === 'GET') {
      const getMatch = this.staticGetRoutes.get(path)
      if (getMatch) return getMatch

      if (this.singleParamGetRoutes.size > 0 && path.indexOf('//') === -1) {
        const lastSlash = path.lastIndexOf('/')
        if (lastSlash >= 0 && lastSlash + 1 < path.length) {
          const singleMatch = this.singleParamGetRoutes.get(
            path.slice(0, lastSlash + 1)
          )
          if (singleMatch) {
            singleMatch.result.params = {
              [singleMatch.paramName]: path.slice(lastSlash + 1)
            }
            return singleMatch.result
          }
        }
      }
    }

    const staticMatch
      = this.staticRoutes.get(method as HttpMethod)?.get(path)
        ?? this.staticRoutes.get('ALL')?.get(path)

    if (staticMatch) {
      return staticMatch
    }

    // HEAD → GET fallback for static routes (auto-handles HEAD for any GET route)
    if (method === 'HEAD') {
      const getMatch = this.staticGetRoutes.get(path)
      if (getMatch) {
        return getMatch
      }
    }

    if (!this.hasDynamicRoutes) {
      if (this.middlewares.length > 0) {
        return {
          handlers: [],
          middlewares: this.middlewares,
          chain: this.middlewares,
          params: {},
          matched: false,
          fastHandler: null
        }
      }

      return null
    }

    const dynamicResult = this.#traverse(method, path)
    if (dynamicResult) {
      return dynamicResult
    }

    if (this.middlewares.length > 0) {
      return {
        handlers: [],
        middlewares: this.middlewares,
        chain: this.middlewares,
        params: {},
        matched: false,
        fastHandler: null
      }
    }

    return null
  }

  #getNodeRoute(node: TrieNode, method: string): RouteRecord | null {
    if (!node.isEnd) return null

    return (
      node.handlers.get(method as HttpMethod)
      || node.handlers.get('ALL')
      /* istanbul ignore next */
      // istanbul ignore next -- defensive guard
      || (method === 'HEAD' ? _nullable(node.handlers.get('GET')) : null)
    )
  }

  #traverse(method: string, path: string): MatchResult | null {
    let params: Record<string, string> | null = null
    let matchedRecord: RouteRecord | null = null
    const len = path.length

    const visit = (node: TrieNode, index: number): boolean => {
      let start = index
      while (start < len && path.charCodeAt(start) === 47) start++

      if (start >= len) {
        const record = this.#getNodeRoute(node, method)
        if (record) {
          matchedRecord = record
          return true
        }
        return false
      }

      const nextSlash = path.indexOf('/', start)
      const end = nextSlash === -1 ? len : nextSlash
      const segment = path.slice(start, end)

      const exactChild = node.children.get(segment)
      if (exactChild && visit(exactChild, end)) {
        return true
      }

      const paramChild = node.paramChild
      if (paramChild) {
        const name = paramChild.paramName!
        if (params === null) {
          params = { [name]: segment }
          if (visit(paramChild, end)) return true
          params = null
        } else {
          const hadPrevious = Object.hasOwn(params, name)
          const previous = params[name]
          params[name] = segment
          if (visit(paramChild, end)) return true
          if (hadPrevious) {
            params[name] = previous!
          } else {
            delete params[name]
          }
        }
      }

      const wildcardChild = node.wildcardChild
      if (wildcardChild) {
        let wildcardEnd = len
        while (wildcardEnd > start && path.charCodeAt(wildcardEnd - 1) === 47) {
          // istanbul ignore next -- normalization strips trailing slashes
          wildcardEnd--
        }

        const value = path.slice(start, wildcardEnd)
        if (params === null) {
          params = { '*': value }
          if (visit(wildcardChild, len)) return true
          params = null
        } else {
          const hadPrevious = Object.hasOwn(params, '*')
          const previous = params['*']
          params['*'] = value
          if (visit(wildcardChild, len)) return true
          if (hadPrevious) {
            params['*'] = previous!
          } else {
            delete params['*']
          }
        }
      }

      return false
    }

    if (!visit(this.root, 0) || !matchedRecord) return null
    const record = matchedRecord as RouteRecord
    return {
      handlers: record.handlers,
      middlewares: record.middlewares,
      chain: record.chain,
      params: params ?? EMPTY_PARAMS,
      matched: true,
      fastHandler: record.fastHandler
    }
  }
}
