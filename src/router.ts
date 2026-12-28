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
  params: Record<string, string>
  matched: boolean
  fastHandler: Handler | null
}

export const EMPTY_PARAMS: Record<string, string> = {}

interface DynamicMatch {
  node: TrieNode
  params: Record<string, string>
}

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

export class RadixRouter {
  private readonly root: TrieNode = createNode()
  private readonly staticGetRoutes = new Map<string, MatchResult>()
  private readonly staticRoutes = new Map<
    HttpMethod,
    Map<string, MatchResult>
  >()

  private readonly middlewares: Handler[] = []
  private readonly _errorMiddlewares: ErrorMiddleware[] = []
  private readonly _routes: [HttpMethod, string, Handler[]][] = []
  private hasDynamicRoutes = false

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

    let node = this.root

    forEachPathSegment(path, (segment) => {
      if (segment.startsWith(':')) {
        const paramName = segment.slice(1)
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
    node.handlers.set(method, {
      handlers,
      middlewares: middlewaresSnapshot,
      fastHandler:
        middlewaresSnapshot.length === 0 && handlers.length === 1
          ? handlers[0]!
          : null
    })
  }

  match(method: string, path: string): MatchResult | null {
    path = normalizeRoutePath(path)

    if (method === 'GET') {
      const getMatch = this.staticGetRoutes.get(path)
      if (getMatch) return getMatch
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
          params: {},
          matched: false,
          fastHandler: null
        }
      }

      return null
    }

    const dynamicMatch = this.#traverse(method, path)

    const routeRecord = dynamicMatch
      ? this.#getNodeRoute(dynamicMatch.node, method)
      : null

    if (dynamicMatch && routeRecord) {
      return {
        handlers: routeRecord.handlers,
        middlewares: routeRecord.middlewares,
        params: dynamicMatch.params,
        matched: true,
        fastHandler: routeRecord.fastHandler
      }
    }

    if (this.middlewares.length > 0) {
      return {
        handlers: [],
        middlewares: this.middlewares,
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

  #traverse(method: string, path: string): DynamicMatch | null {
    // Recursive descent with a single mutable params record: exact child
    // first, then param, then wildcard, backtracking into the next branch
    // on failure and restoring any overwritten param value. This allocates
    // no per-segment state objects, stack entries or param link nodes --
    // only the params record itself (created on the first param branch).
    // Depth is bounded by the segment count of the URL.
    let params: Record<string, string> | null = null

    const restoreParam = (
      name: string,
      hadPrevious: boolean,
      previous: string | undefined
    ): void => {
      if (params === null) return
      if (hadPrevious) {
        params[name] = previous!
      } else {
        delete params[name]
      }
    }

    const visit = (node: TrieNode, index: number): TrieNode | null => {
      let start = index
      while (start < path.length && path.charCodeAt(start) === 47) start++

      if (start >= path.length) {
        return this.#getNodeRoute(node, method) ? node : null
      }

      let end = start + 1
      while (end < path.length && path.charCodeAt(end) !== 47) end++

      const segment = path.slice(start, end)

      const exactChild = node.children.get(segment)
      if (exactChild) {
        const hit = visit(exactChild, end)
        if (hit) return hit
      }

      if (node.paramChild) {
        params ??= {}
        const name = node.paramChild.paramName!
        const hadPrevious = Object.hasOwn(params, name)
        const previous = params[name]
        params[name] = segment
        const hit = visit(node.paramChild, end)
        if (hit) return hit
        restoreParam(name, hadPrevious, previous)
      }

      if (node.wildcardChild) {
        let wildcardEnd = path.length
        while (wildcardEnd > start && path.charCodeAt(wildcardEnd - 1) === 47) {
          // istanbul ignore next -- normalization strips trailing slashes
          wildcardEnd--
        }

        params ??= {}
        const hadPrevious = Object.hasOwn(params, '*')
        const previous = params['*']
        params['*'] = path.slice(start, wildcardEnd)
        const hit = visit(node.wildcardChild, path.length)
        if (hit) return hit
        restoreParam('*', hadPrevious, previous)
      }

      return null
    }

    const node = visit(this.root, 0)
    return node ? { node, params: params ?? {} } : null
  }
}
