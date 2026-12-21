// Import the cookie/request helpers from the `@tanstack/start-server-core/request-response`
// subpath, NOT the package root or the `@tanstack/react-start/server` barrel that
// re-exports it. Those roots pull in `createStartHandler`, which references the
// per-app virtual modules `#tanstack-router-entry` / `#tanstack-start-entry`; when a
// downstream app pre-bundles this SDK as a dependency (e.g. Vite's dep optimizer),
// those specifiers cannot be resolved and the consumer's `vite dev`/build fails
// during dependency optimization. The roots also drag in the SSR renderer
// (renderRouterToString → react-dom/server), which would bloat a client bundle that
// transitively reaches this module and break hydration. The `/request-response`
// subpath exposes the same helpers with neither problem, but it is only exported by
// @tanstack/start-server-core 1.169.8 and later (it is absent through 1.169.7). That is
// the floor pinned in package.json peerDependencies and devDependencies.
// @tanstack/react-start pins core transitively at an exact version, and older
// react-start releases pin a core below this floor, so do not assume an already-installed
// core is new enough.
import {
  getCookie,
  getCookies,
  getRequest,
  setCookie,
  deleteCookie,
} from '@tanstack/start-server-core/request-response'
import type {
  CookieHandler,
  CookieSerializeOptions,
} from '@auth0/auth0-server-js'

// Cookies written during each request, `null` for a deleted one. Keyed by the
// request object (`getRequest()` returns the same one for the whole request), so
// the entries are per request and are dropped with it. Module-private: every
// handler instance shares it, so the transaction and session stores agree.
const writesByRequest = new WeakMap<Request, Map<string, string | null>>()

function writesForCurrentRequest(): Map<string, string | null> | undefined {
  return writesByRequest.get(getRequest())
}

function recordWrite(name: string, value: string | null): void {
  const request = getRequest()
  let writes = writesByRequest.get(request)
  if (!writes) {
    writes = new Map()
    writesByRequest.set(request, writes)
  }
  writes.set(name, value)
}

/**
 * Bridges `@auth0/auth0-server-js`'s {@link CookieHandler} contract onto
 * TanStack Start's request/response cookie utilities.
 *
 * Unlike the Nuxt/Fastify adapters, no `storeOptions` (event/request/reply)
 * needs to be threaded through: TanStack Start resolves the current request
 * implicitly via its own server-side context (`getRequest()` / `getH3Event()`),
 * so `getCookie`/`setCookie`/`deleteCookie` already operate on the in-flight
 * request. This keeps every server call site free of request plumbing.
 *
 * `storeOptions` is therefore unused here. The type parameter is `void` to make
 * that explicit while still satisfying the generic interface.
 *
 * Reads see the writes made earlier in the same request. TanStack Start's
 * `getCookie`/`getCookies` parse the request's `Cookie` header, which is what the
 * browser sent, so a cookie set on the response is not visible to them. The
 * foundation reads the session again after it saves it (for example a second
 * token call in one request), so this handler records each write and applies it on
 * top of what TanStack Start returns. The response is written exactly as before.
 *
 * The record is by cookie name only: it does not model `path` or `domain`. A cookie
 * written with a `path` that the browser would not send to this URL is still found by
 * a later read in the same request. The SDK's own cookies all use `path: '/'`.
 */
export class TanStackStartCookieHandler implements CookieHandler<void> {
  setCookie(
    name: string,
    value: string,
    options?: CookieSerializeOptions,
  ): void {
    setCookie(name, value, options)
    // `maxAge: 0` is how a store asks to clear a cookie, and the browser drops it,
    // so a later read must not find it.
    recordWrite(name, options?.maxAge != null && options.maxAge <= 0 ? null : value)
  }

  getCookie(name: string): string | undefined {
    const writes = writesForCurrentRequest()
    if (writes?.has(name)) return writes.get(name) ?? undefined
    return getCookie(name)
  }

  getCookies(): Record<string, string> {
    const sent = getCookies()
    const writes = writesForCurrentRequest()
    if (!writes?.size) return sent
    // A new object: the one TanStack Start returned is left untouched. It has no
    // prototype, like the one it returns, so a cookie named `__proto__` is a plain key.
    const merged: Record<string, string> = Object.assign(Object.create(null), sent)
    for (const [name, value] of writes) {
      if (value === null) delete merged[name]
      else merged[name] = value
    }
    return merged
  }

  deleteCookie(name: string, _storeOptions?: void, options?: CookieSerializeOptions): void {
    // TanStack Start's deleteCookie takes (name, options); the middle
    // storeOptions slot from the interface is unused.
    deleteCookie(name, options)
    recordWrite(name, null)
  }
}
