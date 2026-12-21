import { describe, expect, it } from 'vitest'
import { StatelessStateStore, type StateData } from '@auth0/auth0-server-js'
import * as requestResponse from '@tanstack/start-server-core/request-response'
import { getRequest, getResponseHeaders } from '@tanstack/start-server-core/request-response'
import { TanStackStartCookieHandler } from './cookie-handler.js'

// The tests in `cookie-handler.test.ts` stand in for TanStack Start's cookie helpers. These run the handler under
// the real ones, so a change in how the library reads or writes cookies, or in what `getRequest()` returns, fails
// here and not silently in production.

const SECRET = 'x'.repeat(32)
const NAME = '__a0_session'

const session = (refreshToken: string): StateData => ({
  user: { sub: 'auth0|1' },
  idToken: '<id_token>',
  refreshToken,
  tokenSets: [],
  internal: { sid: 'sid-1', createdAt: Math.floor(Date.now() / 1000) },
})

const newStore = () => new StatelessStateStore({ secret: SECRET }, new TanStackStartCookieHandler())

// The library has two ways to run a request, and each exists only in some versions of
// `@tanstack/start-server-core`, so the module is read through this type and not through named imports:
// - `requestHandler` runs a request and returns the response, in 1.169.8 to 1.169.40 (removed in 1.169.41);
// - `createServerEntry` runs a request in the same scope, in 1.169.41 and later. It does not build the response, so
//   the Set-Cookie headers are read with `getResponseHeaders()` while the request is still running.
type RequestRunners = {
  requestHandler?: (
    handler: () => Promise<Response>,
  ) => (request: Request, options: object) => Promise<Response>
  createServerEntry?: (entry: { fetch: (request: Request) => Promise<Response> }) => {
    fetch: (request: Request) => Promise<Response>
  }
}
const runners = requestResponse as unknown as RequestRunners

/** Runs `fn` as one real TanStack Start request carrying `cookies`, and returns its result and the Set-Cookie headers. */
async function inRequest<T>(cookies: Record<string, string>, fn: () => Promise<T>) {
  let result: T | undefined
  let setCookies: string[] = []
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
  const request = new Request('https://app.example.com/', { headers: cookie ? { cookie } : {} })

  if (runners.createServerEntry) {
    await runners.createServerEntry({
      fetch: async () => {
        result = await fn()
        setCookies = getResponseHeaders().getSetCookie()
        return new Response('ok')
      },
    }).fetch(request)
  } else if (runners.requestHandler) {
    const handle = runners.requestHandler(async () => {
      result = await fn()
      return new Response('ok')
    })
    setCookies = (await handle(request, {})).headers.getSetCookie()
  } else {
    throw new Error('@tanstack/start-server-core/request-response has neither createServerEntry nor requestHandler')
  }
  return { result: result as T, setCookies }
}

/** The cookies the browser holds after it has applied the Set-Cookie headers of a response. */
function jarAfter(sent: Record<string, string>, setCookies: string[]) {
  const jar = { ...sent }
  for (const header of setCookies) {
    const [pair = '', ...attributes] = header.split('; ')
    const separator = pair.indexOf('=')
    const name = pair.slice(0, separator)
    if (attributes.some((attribute) => /^Max-Age=0$/i.test(attribute))) {
      delete jar[name]
    } else {
      jar[name] = pair.slice(separator + 1)
    }
  }
  return jar
}

describe('TanStackStartCookieHandler under the real TanStack Start request helpers', () => {
  it('reads the session it saved earlier in the same request, and the next request reads the last save', async () => {
    const first = await inRequest({}, () => newStore().set(NAME, session('RT0')))
    const sent = jarAfter({}, first.setCookies)

    const second = await inRequest(sent, async () => {
      const store = newStore()
      await store.set(NAME, session('RT1'))
      return (await store.get(NAME))?.refreshToken
    })

    expect(second.result).toBe('RT1')

    const jar = jarAfter(sent, second.setCookies)
    const third = await inRequest(jar, async () => (await newStore().get(NAME))?.refreshToken)
    expect(third.result).toBe('RT1')
  })

  it('does not share a write with another request', async () => {
    const first = await inRequest({}, () => newStore().set(NAME, session('RT0')))
    const sent = jarAfter({}, first.setCookies)

    await inRequest(sent, () => newStore().set(NAME, session('RT1')))
    const other = await inRequest(sent, async () => (await newStore().get(NAME))?.refreshToken)

    // This request carries the cookies sent before the write above, so it still reads RT0.
    expect(other.result).toBe('RT0')
  })

  // The handler keeps its writes in a map keyed by the object `getRequest()` returns. If the library ever returns a
  // new object on each call, the writes would be lost and a read would see the old refresh token. This test fails
  // first and says why.
  it('gives the same request object on every call within one request, and another one for the next request', async () => {
    const first = await inRequest({}, async () => {
      const before = getRequest()
      await Promise.resolve()
      return { before, same: before === getRequest() }
    })
    const second = await inRequest({}, async () => getRequest())

    expect(first.result.same).toBe(true)
    expect(second.result).not.toBe(first.result.before)
  })
})
