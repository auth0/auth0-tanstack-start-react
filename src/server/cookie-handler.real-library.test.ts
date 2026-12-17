import { describe, expect, it } from 'vitest'
import { StatelessStateStore, type StateData } from '@auth0/auth0-server-js'
import { requestHandler } from '@tanstack/start-server-core/request-response'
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

/** Runs `fn` as one real TanStack Start request carrying `cookies`, and returns its result and the Set-Cookie headers. */
async function inRequest<T>(cookies: Record<string, string>, fn: () => Promise<T>) {
  let result: T | undefined
  const handle = requestHandler(async () => {
    result = await fn()
    return new Response('ok')
  })
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
  const response = await handle(
    new Request('https://app.example.com/', { headers: cookie ? { cookie } : {} }),
    {},
  )
  return { result: result as T, setCookies: response.headers.getSetCookie() }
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
})
