import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useRouteContext } from '@tanstack/react-router'
import type {
  Auth0RouterContext,
  AuthorizationParameters,
} from '../types/index.js'
import { buildLoginHref } from '../login-url.js'
import { setClientAuthCache, clearClientAuthCache } from './auth-cache.js'

/** Extra options accepted by the client `login` redirect. */
export interface LoginRedirectOptions {
  /**
   * Extra OIDC authorization parameters (e.g. `screen_hint`, `connection`,
   * `login_hint`, `prompt`). Forwarded as query params to the login route,
   * where the server handler filters and applies them.
   *
   * SDK-controlled OAuth params (`scope`, `audience`, `state`, `redirect_uri`,
   * and similar) are ignored here; the login route drops them. Set `scope` and
   * `audience` on `auth0Server({ authorizationParams })` instead.
   */
  authorizationParams?: AuthorizationParameters
}

/**
 * Internal React context carrying the live auth state plus the imperative
 * actions. Consumed by the SDK hooks; not exported directly.
 */
export interface Auth0ContextValue extends Auth0RouterContext {
  /** Redirects the browser to the Auth0 login route. */
  login: (returnTo?: string, options?: LoginRedirectOptions) => void
  /** Clears the client cache and redirects to the Auth0 logout route. */
  logout: () => void
  /** Login / logout route paths (for imperative navigation). */
  routes: { login: string; logout: string }
}

const Auth0Context = createContext<Auth0ContextValue | null>(null)

/**
 * The raw React context, exported for test utilities that need to inject a
 * mocked value directly (see `/testing`'s `Auth0TestProvider`).
 * @internal
 */
export const Auth0ContextForTesting = Auth0Context

/** @internal */
export function useAuth0Context(): Auth0ContextValue {
  const ctx = useContext(Auth0Context)
  if (!ctx) {
    throw new Error(
      'Auth0 hooks must be used within <Auth0Provider>. ' +
        'Wrap your app (in __root.tsx) with <Auth0Provider>.',
    )
  }
  return ctx
}

/**
 * Props for {@link Auth0Provider}. In RWA/SSR mode the provider reads the
 * server-hydrated auth state from route context, so configuration props are
 * optional — only route-path overrides are accepted.
 */
export interface Auth0ProviderProps {
  children: ReactNode
  /** Override the login route path. Default: `/auth/login`. */
  loginPath?: string
  /** Override the logout route path. Default: `/auth/logout`. */
  logoutPath?: string
  /**
   * The route id whose context carries `auth0` (populated by
   * `auth0BeforeLoad()`). Defaults to the root route id `__root__`. Override
   * only if your app names or structures its root route differently.
   */
  from?: string
}

/**
 * `useRouteContext` with its route-id generics erased.
 *
 * The SDK reads the context from a route id chosen at runtime (`from`), so the
 * router's per-route types add nothing here. Resolving them is also costly:
 * since `@tanstack/react-router` 1.171.0 the call fails to type-check with
 * TS2589 ("Type instantiation is excessively deep") when the DTS build runs.
 * Typing it by hand keeps the build independent of the router's type-level
 * changes.
 *
 * The cast means the compiler no longer checks this call against the real hook.
 * `provider.router.test.tsx` renders the provider under a real router to cover that.
 */
const useUntypedRouteContext = useRouteContext as unknown as (options: {
  from: string
  select: (context: { auth0?: Auth0RouterContext }) => Auth0RouterContext | undefined
}) => Auth0RouterContext | undefined

/**
 * Root provider. Place in `__root.tsx`. In RWA/SSR mode it reads the auth state
 * resolved server-side (via `auth0BeforeLoad()` → `context.auth0`), keeps the
 * client-side cache in sync for zero-round-trip client navigation, and exposes
 * reactive auth state + login/logout actions to the hooks and components.
 */
export function Auth0Provider({
  children,
  loginPath = '/auth/login',
  logoutPath = '/auth/logout',
  from = '__root__',
}: Auth0ProviderProps) {
  // Read the auth state hydrated into the route context. `useRouteContext`
  // throws if `from` is not a real route id, so translate that into a clear SDK
  // message rather than an opaque router error. This surfaces the common
  // misconfiguration where the root route is named or structured differently.
  let routeContext: Auth0RouterContext | undefined
  try {
    routeContext = useUntypedRouteContext({
      from,
      select: (ctx) => ctx.auth0,
    })
  } catch (error) {
    throw new Error(
      `Auth0Provider could not read the route context from "${from}". Ensure ` +
        `auth0BeforeLoad() is set on that route (usually __root.tsx). If your ` +
        `root route uses a different id, pass it via the Auth0Provider "from" prop.`,
      { cause: error },
    )
  }

  const [authState] = useState<Auth0RouterContext>(
    () =>
      routeContext ?? {
        user: undefined,
        isAuthenticated: false,
        status: 'unresolved',
        isLoading: false,
      },
  )

  // Keep the module-level cache in sync so client-side navigations
  // (auth0BeforeLoad) read the resolved state without a server round-trip.
  useEffect(() => {
    if (routeContext) setClientAuthCache(routeContext)
  }, [routeContext])

  const current = routeContext ?? authState

  const value = useMemo<Auth0ContextValue>(() => {
    // login/logout use a hard browser navigation (not TanStack Router) on
    // purpose: the auth routes are server-handled and the browser must reload so
    // a fresh session cookie is read. This intentionally bypasses the router's
    // client-side transition.
    const navigate = (href: string) => {
      window.location.assign(href)
    }
    return {
      ...current,
      routes: { login: loginPath, logout: logoutPath },
      login: (returnTo?: string, options?: LoginRedirectOptions) => {
        // Forward returnTo plus any extra authorization params (e.g. screen_hint,
        // connection, prompt) as query params; the server login handler reads and
        // filters them before starting the interactive login. Shared with the
        // imperative login() and the route guards so every surface behaves alike.
        navigate(
          buildLoginHref(loginPath, {
            returnTo,
            authorizationParams: options?.authorizationParams,
          }),
        )
      },
      logout: () => {
        // Clear the module cache, then hand off to the server logout route with a
        // hard browser navigation. We deliberately do NOT call router.invalidate()
        // here: the full-document navigation tears down and reloads the page, so
        // any router state is discarded anyway. Invalidating first re-runs the
        // current route's `beforeLoad` with the cache already cleared, which makes
        // a `requireAuth` guard on the current page redirect to login and cancel
        // the in-flight logout navigation (logout appears to log the user back in).
        clearClientAuthCache()
        navigate(logoutPath)
      },
    }
  }, [current, loginPath, logoutPath])

  return <Auth0Context.Provider value={value}>{children}</Auth0Context.Provider>
}
