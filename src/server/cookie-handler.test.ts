import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StatelessStateStore, type StateData } from '@auth0/auth0-server-js'

// A stand-in for TanStack Start's `/request-response` helpers. It keeps the two
// properties of the real ones that matter here:
//   - `getCookies()` re-reads the cookies the browser SENT on every call, so a
//     cookie written to the response is never visible to it;
//   - `setCookie` / `deleteCookie` only add to the RESPONSE.
// `getRequest()` returns one stable `Request` per simulated request.
const lib = vi.hoisted(() => ({
  getRequest: vi.fn(),
  getCookie: vi.fn(),
  getCookies: vi.fn(),
  setCookie: vi.fn(),
  deleteCookie: vi.fn(),
}))
vi.mock('@tanstack/start-server-core/request-response', () => lib)

import { TanStackStartCookieHandler } from './cookie-handler.js'

let currentRequest: Request
// Cookies the browser sent with each request.
const sentCookies = new WeakMap<Request, Record<string, string>>()
// Set-Cookie / clear calls made on each response (null = cleared). A later call
// for the same name replaces the earlier one, as h3 does.
const responseCookies = new WeakMap<Request, Map<string, string | null>>()

function startRequest(sent: Record<string, string> = {}): Request {
  currentRequest = new Request('https://app.example.com/')
  sentCookies.set(currentRequest, { ...sent })
  responseCookies.set(currentRequest, new Map())
  return currentRequest
}

/** The cookies the browser would send next, after applying this request's response. */
function browserJarAfter(request: Request): Record<string, string> {
  const jar = { ...sentCookies.get(request) }
  for (const [name, value] of responseCookies.get(request) ?? []) {
    if (value === null) delete jar[name]
    else jar[name] = value
  }
  return jar
}

function sentNow(): Record<string, string> {
  return Object.assign(Object.create(null), sentCookies.get(currentRequest))
}

beforeEach(() => {
  vi.resetAllMocks()
  lib.getRequest.mockImplementation(() => currentRequest)
  lib.getCookies.mockImplementation(() => sentNow())
  lib.getCookie.mockImplementation((name: string) => sentNow()[name])
  lib.setCookie.mockImplementation((name: string, value: string) => {
    responseCookies.get(currentRequest)?.set(name, value)
  })
  lib.deleteCookie.mockImplementation((name: string) => {
    responseCookies.get(currentRequest)?.set(name, null)
  })
  startRequest()
})

describe('TanStackStartCookieHandler', () => {
  describe('read after write in one request', () => {
    it('getCookie returns the value written by setCookie', () => {
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'new')

      expect(handler.getCookie('s')).toBe('new')
    })

    it('getCookie returns the written value over one the browser sent', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'new')

      expect(handler.getCookie('s')).toBe('new')
    })

    it('getCookies includes the written value and keeps the cookies the browser sent', () => {
      startRequest({ other: 'o', s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'new')
      handler.setCookie('fresh', 'f')

      expect(handler.getCookies()).toEqual({ other: 'o', s: 'new', fresh: 'f' })
    })

    it('getCookie returns undefined after deleteCookie', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.deleteCookie('s')

      expect(handler.getCookie('s')).toBeUndefined()
    })

    it('getCookies omits a deleted name', () => {
      startRequest({ a: '1', s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.deleteCookie('s')

      expect(handler.getCookies()).toEqual({ a: '1' })
      expect(Object.keys(handler.getCookies())).not.toContain('s')
    })

    it('setCookie with maxAge 0 is a clear: a later read does not find the cookie, and the library still gets maxAge 0', () => {
      startRequest({ a: '1', s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', '', { maxAge: 0 })

      expect(lib.setCookie).toHaveBeenCalledWith('s', '', { maxAge: 0 })
      expect(handler.getCookie('s')).toBeUndefined()
      expect(handler.getCookies()).toEqual({ a: '1' })
    })

    it('a delete after a set in the same request wins', () => {
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'new')
      handler.deleteCookie('s')

      expect(handler.getCookie('s')).toBeUndefined()
      expect(handler.getCookies()).toEqual({})
    })

    it('a set after a delete in the same request wins', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.deleteCookie('s')
      handler.setCookie('s', 'new')

      expect(handler.getCookie('s')).toBe('new')
      expect(handler.getCookies()).toEqual({ s: 'new' })
    })

    it('the last of several sets wins', () => {
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'one')
      handler.setCookie('s', 'two')

      expect(handler.getCookie('s')).toBe('two')
    })

    it('an empty string written by setCookie is returned as an empty string', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', '')

      expect(handler.getCookie('s')).toBe('')
    })

    it('two handler instances see the same writes within a request', () => {
      const writer = new TanStackStartCookieHandler()
      const reader = new TanStackStartCookieHandler()

      writer.setCookie('s', 'new')

      expect(reader.getCookie('s')).toBe('new')
      expect(reader.getCookies()).toEqual({ s: 'new' })
    })
  })

  describe('names never written in this request', () => {
    it('getCookie falls back to the library', () => {
      startRequest({ sent: 'from-browser', s: 'x' })
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'new')

      expect(handler.getCookie('sent')).toBe('from-browser')
      expect(handler.getCookie('missing')).toBeUndefined()
    })

    it('getCookies returns what the library returned when nothing was written', () => {
      startRequest({ a: '1', b: '2' })
      const handler = new TanStackStartCookieHandler()

      expect(handler.getCookies()).toEqual({ a: '1', b: '2' })
    })
  })

  describe('the library result is not modified', () => {
    it('getCookies does not mutate the object the library returned', () => {
      const libraryResult = Object.freeze({ a: '1', s: 'old' }) as Record<string, string>
      lib.getCookies.mockReturnValue(libraryResult)
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('s', 'new')
      handler.setCookie('fresh', 'f')
      handler.deleteCookie('a')
      const merged = handler.getCookies()

      expect(merged).toEqual({ s: 'new', fresh: 'f' })
      expect(merged).not.toBe(libraryResult)
      expect(libraryResult).toEqual({ a: '1', s: 'old' })
    })

    it('a later call does not see edits made to an earlier getCookies result', () => {
      startRequest({ a: '1' })
      const handler = new TanStackStartCookieHandler()
      handler.setCookie('s', 'new')

      const first = handler.getCookies()
      first.s = 'tampered'
      delete first.a

      expect(handler.getCookies()).toEqual({ a: '1', s: 'new' })
    })

    it('a cookie named like an Object.prototype member is stored as a plain name', () => {
      const handler = new TanStackStartCookieHandler()

      handler.setCookie('__proto__', 'p')
      handler.setCookie('constructor', 'c')

      expect(handler.getCookie('__proto__')).toBe('p')
      expect(handler.getCookie('constructor')).toBe('c')
      expect(Object.keys(handler.getCookies()).sort()).toEqual(['__proto__', 'constructor'])
      expect(Object.getPrototypeOf(handler.getCookies())).toBeNull()
    })
  })

  describe('per request isolation', () => {
    it('a write in one request is not visible in the next request', () => {
      const handler = new TanStackStartCookieHandler()
      handler.setCookie('s', 'from-request-1')

      startRequest()

      expect(handler.getCookie('s')).toBeUndefined()
      expect(handler.getCookies()).toEqual({})
    })

    it('a delete in one request does not hide the cookie from the next request', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()
      handler.deleteCookie('s')

      startRequest({ s: 'old' })

      expect(handler.getCookie('s')).toBe('old')
      expect(handler.getCookies()).toEqual({ s: 'old' })
    })

    it('returning to an earlier request still sees its own writes', () => {
      const handler = new TanStackStartCookieHandler()
      const first = startRequest()
      handler.setCookie('s', 'first')

      startRequest()
      handler.setCookie('s', 'second')

      currentRequest = first
      expect(handler.getCookie('s')).toBe('first')
    })
  })

  describe('deleteCookie of a name that was never set', () => {
    it('does not throw and reads as undefined', () => {
      const handler = new TanStackStartCookieHandler()

      expect(() => handler.deleteCookie('never-set')).not.toThrow()

      expect(handler.getCookie('never-set')).toBeUndefined()
      expect(handler.getCookies()).toEqual({})
    })

    it('still clears the cookie on the response', () => {
      const handler = new TanStackStartCookieHandler()

      handler.deleteCookie('never-set')

      expect(lib.deleteCookie).toHaveBeenCalledTimes(1)
      expect(lib.deleteCookie).toHaveBeenCalledWith('never-set', undefined)
    })
  })

  describe('the response is written exactly as before', () => {
    it('setCookie passes name, value and options to the library', () => {
      const handler = new TanStackStartCookieHandler()
      const options = { httpOnly: true, sameSite: 'lax' as const, path: '/', maxAge: 60 }

      handler.setCookie('s', 'v', options)
      handler.setCookie('t', 'w')

      expect(lib.setCookie).toHaveBeenCalledTimes(2)
      expect(lib.setCookie).toHaveBeenNthCalledWith(1, 's', 'v', options)
      expect(lib.setCookie).toHaveBeenNthCalledWith(2, 't', 'w', undefined)
      expect([...(responseCookies.get(currentRequest) ?? [])]).toEqual([
        ['s', 'v'],
        ['t', 'w'],
      ])
    })

    it('deleteCookie passes name and options (not the store options) to the library', () => {
      const handler = new TanStackStartCookieHandler()
      const options = { httpOnly: true, path: '/' }

      handler.deleteCookie('s', undefined, options)
      handler.deleteCookie('t')

      expect(lib.deleteCookie).toHaveBeenCalledTimes(2)
      expect(lib.deleteCookie).toHaveBeenNthCalledWith(1, 's', options)
      expect(lib.deleteCookie).toHaveBeenNthCalledWith(2, 't', undefined)
    })

    it('reading does not write to the response', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()
      handler.setCookie('a', '1')
      lib.setCookie.mockClear()

      handler.getCookie('a')
      handler.getCookie('s')
      handler.getCookies()

      expect(lib.setCookie).not.toHaveBeenCalled()
      expect(lib.deleteCookie).not.toHaveBeenCalled()
    })

    it('a write the library rejects is not visible to later reads', () => {
      const handler = new TanStackStartCookieHandler()
      lib.setCookie.mockImplementationOnce(() => {
        throw new Error('invalid cookie')
      })

      expect(() => handler.setCookie('s', 'v')).toThrow('invalid cookie')

      expect(handler.getCookie('s')).toBeUndefined()
      expect(handler.getCookies()).toEqual({})
    })

    it('a delete the library rejects does not hide the cookie', () => {
      startRequest({ s: 'old' })
      const handler = new TanStackStartCookieHandler()
      lib.deleteCookie.mockImplementationOnce(() => {
        throw new Error('invalid cookie')
      })

      expect(() => handler.deleteCookie('s')).toThrow('invalid cookie')

      expect(handler.getCookie('s')).toBe('old')
    })
  })

  describe('outside a request context', () => {
    // The real helpers throw when no TanStack Start request is active. The
    // handler must keep throwing the same error, and must not swallow it.
    const NO_EVENT = 'No StartEvent found in AsyncLocalStorage'

    beforeEach(() => {
      const fail = () => {
        throw new Error(NO_EVENT)
      }
      lib.getRequest.mockImplementation(fail)
      lib.getCookie.mockImplementation(fail)
      lib.getCookies.mockImplementation(fail)
      lib.setCookie.mockImplementation(fail)
      lib.deleteCookie.mockImplementation(fail)
    })

    it('every method throws the library error', () => {
      const handler = new TanStackStartCookieHandler()

      expect(() => handler.setCookie('s', 'v')).toThrow(NO_EVENT)
      expect(() => handler.getCookie('s')).toThrow(NO_EVENT)
      expect(() => handler.getCookies()).toThrow(NO_EVENT)
      expect(() => handler.deleteCookie('s')).toThrow(NO_EVENT)
    })
  })
})

// The handler is used by the foundation's real StatelessStateStore. These tests
// run the store itself, so they cover the whole in-request sequence the SDK does:
// read the session, save a rotated one, read it again.
describe('TanStackStartCookieHandler with the foundation StatelessStateStore', () => {
  const SECRET = 'x'.repeat(32)
  const NAME = '__a0_session'

  function state(refreshToken: string, idTokenSize = 10): StateData {
    return {
      user: { sub: 'auth0|1' },
      idToken: 'i'.repeat(idTokenSize),
      refreshToken,
      tokenSets: [],
      internal: { sid: 'sid-1', createdAt: Math.floor(Date.now() / 1000) },
    }
  }

  function newStore() {
    return new StatelessStateStore<void>({ secret: SECRET }, new TanStackStartCookieHandler())
  }

  /** Saves a session in its own request and returns the cookies the browser then holds. */
  async function sessionJarWith(refreshToken: string, idTokenSize = 10) {
    const first = startRequest()
    await newStore().set(NAME, state(refreshToken, idTokenSize))
    return browserJarAfter(first)
  }

  it('get returns the session that set saved earlier in the same request', async () => {
    startRequest(await sessionJarWith('RT0'))
    const store = newStore()

    expect((await store.get(NAME))?.refreshToken).toBe('RT0')
    await store.set(NAME, state('RT1'))

    expect((await store.get(NAME))?.refreshToken).toBe('RT1')
  })

  it('a second save in one request builds on the first save', async () => {
    startRequest(await sessionJarWith('RT0'))
    const request = currentRequest
    const store = newStore()

    // Two token calls in one request, each reading the session before saving.
    const first = await store.get(NAME)
    await store.set(NAME, { ...first!, refreshToken: 'RT1' })
    const second = await store.get(NAME)
    await store.set(NAME, { ...second!, refreshToken: 'RT2' })

    expect(first?.refreshToken).toBe('RT0')
    expect(second?.refreshToken).toBe('RT1')

    startRequest(browserJarAfter(request))
    expect((await newStore().get(NAME))?.refreshToken).toBe('RT2')
  })

  it('leaves no stale chunk when a second save in one request needs fewer chunks', async () => {
    const request = startRequest()
    const store = newStore()

    await store.set(NAME, state('big', 9000))
    const bigChunks = [...(responseCookies.get(request)?.keys() ?? [])]
    await store.set(NAME, state('small'))

    // The big save really did use several chunks, and the small one only the first.
    expect(bigChunks.length).toBeGreaterThan(2)
    expect(Object.keys(browserJarAfter(request))).toEqual([`${NAME}.0`])

    startRequest(browserJarAfter(request))
    expect((await newStore().get(NAME))?.refreshToken).toBe('small')
  })

  it('shrinking from chunks the browser sent removes the extra ones', async () => {
    startRequest(await sessionJarWith('big', 9000))
    const request = currentRequest
    expect(Object.keys(sentCookies.get(request) ?? {}).length).toBeGreaterThan(2)

    await newStore().set(NAME, state('small'))

    expect(Object.keys(browserJarAfter(request))).toEqual([`${NAME}.0`])
    startRequest(browserJarAfter(request))
    expect((await newStore().get(NAME))?.refreshToken).toBe('small')
  })

  it('delete after set in the same request leaves no session behind', async () => {
    const request = startRequest()
    const store = newStore()

    await store.set(NAME, state('RT0'))
    await store.delete(NAME)

    expect(await store.get(NAME)).toBeUndefined()
    expect(browserJarAfter(request)).toEqual({})
  })

  it('delete clears the session the browser sent', async () => {
    startRequest(await sessionJarWith('RT0'))
    const request = currentRequest
    const store = newStore()

    await store.delete(NAME)

    expect(await store.get(NAME)).toBeUndefined()
    expect(browserJarAfter(request)).toEqual({})
  })

  it('a save in one request does not leak into the next request', async () => {
    const jar = await sessionJarWith('RT0')

    startRequest(jar)
    await newStore().set(NAME, state('RT1'))

    // A new request carrying the old cookies (e.g. a parallel one) sees RT0.
    startRequest(jar)
    expect((await newStore().get(NAME))?.refreshToken).toBe('RT0')
  })
})
