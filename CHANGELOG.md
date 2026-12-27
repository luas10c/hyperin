# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-27

### Breaking Changes

- `json()` no longer sanitizes the parsed body by default. The recursive
  rebuild that stripped `__proto__`, `constructor` and `prototype` keys (and
  converted plain objects to null-prototype records) is now opt-in via the
  new `json({ sanitize: true })` option. Bodies are returned exactly as
  produced by `JSON.parse` unless `sanitize: true` is passed. Code that
  relied on the implicit stripping must enable the option explicitly.

### Performance

- Fast path dispatch for routes with a single handler and no middlewares,
  precomputed at registration on the router match (`fastHandler`). Eligible
  routes skip the `AsyncLocalStorage` wrapper, per-handler `next` closures
  and promise chaining; routes with registered error middlewares keep using
  the generic pipeline. Note: `shutdown()` called from inside a fast-path
  handler is not drain-exempt.
- Dynamic route traversal rewritten as a recursive descent over a single
  mutable params record — no per-segment state objects, explicit
  backtracking stack or param link nodes are allocated.
- `request.params` for static routes is now created lazily on first access
  instead of allocating an empty object per request.
- With trust proxy disabled (the default), dispatch no longer populates
  `request.locals` (`trustProxy`, `trustedClientIp`,
  `trustedForwardedProtocol`) or resolves the client IP eagerly;
  `request.ipAddress` still resolves from the socket address, and manual
  `locals.trustedClientIp` assignments are still honored. When trust proxy
  is enabled, the previous eager behavior is unchanged.
- `Response` sent tracking switched from a symbol-keyed state object to a
  direct internal flag.
