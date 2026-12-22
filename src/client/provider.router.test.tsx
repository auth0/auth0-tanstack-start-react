import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import type { Auth0RouterContext } from '../types/index.js'
import { Auth0Provider, useAuth0Context } from './provider.js'

/**
 * `Auth0Provider` reads the route context through a hand-typed cast of
 * `useRouteContext` (see `useUntypedRouteContext`), so the compiler does not
 * check that call against the real hook. `provider.test.tsx` mocks
 * `@tanstack/react-router`, so it cannot notice if a router release changes how
 * `from` or `select` behave. These tests render the provider under a REAL router.
 */

const RESOLVED: Auth0RouterContext = {
  user: { sub: 'auth0|1', name: 'Ada' },
  isAuthenticated: true,
  status: 'resolved',
  isLoading: false,
}

function Probe() {
  const { isAuthenticated, user, status } = useAuth0Context()
  return (
    <div data-testid="probe">
      {`${status}|${String(isAuthenticated)}|${user?.sub ?? 'none'}`}
    </div>
  )
}

function renderApp(providerProps: { from?: string }) {
  const rootRoute = createRootRoute({
    // What `auth0BeforeLoad()` puts on the root route in a real app.
    beforeLoad: () => ({ auth0: RESOLVED }),
    component: () => (
      <Auth0Provider {...providerProps}>
        <Probe />
      </Auth0Provider>
    ),
    errorComponent: ({ error }) => (
      <div data-testid="error">{(error as Error).message}</div>
    ),
  })
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

describe('Auth0Provider under a real router', () => {
  beforeEach(() => {
    // jsdom does not implement scrollTo; the router calls it after navigation.
    vi.stubGlobal('scrollTo', vi.fn())
  })

  it('reads context.auth0 from the root route', async () => {
    renderApp({})
    expect((await screen.findByTestId('probe')).textContent).toBe(
      'resolved|true|auth0|1',
    )
  })

  it('reads it from an explicit `from` that is the root route id', async () => {
    renderApp({ from: '__root__' })
    expect((await screen.findByTestId('probe')).textContent).toBe(
      'resolved|true|auth0|1',
    )
  })

  it('throws the SDK error when `from` is not a route id', async () => {
    renderApp({ from: '/not-a-route' })
    const message = (await screen.findByTestId('error')).textContent
    expect(message).toContain('could not read the route context')
    expect(message).toContain('"/not-a-route"')
  })
})
