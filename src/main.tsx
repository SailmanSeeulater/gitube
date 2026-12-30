import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import App from './App'
import { initAnalytics } from './analytics/umami'
import { initSignIn } from './auth/signIn'
import { useAppStore } from './store/useAppStore'
import { applyTheme } from './theme/applyTheme'
import { getTheme } from './theme/themes'

// The saved theme goes on <html> before React's first (asynchronous) render, so nothing paints in
// another theme first. (theme-boot, injected into index.html by vite.config.ts, did this already
// before the stylesheet painted; this covers a page without it.) App keeps it in sync afterwards.
applyTheme(getTheme(useAppStore.getState().themeId))

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5 * 60 * 1000 } },
})

// A visitor just back from signing in with GitHub, or opening the page on an expired sign-in, gets
// a working token before the first render, so nothing starts fetching without it (src/auth/signIn.ts).
// Without either, this waits a microtask.
void initSignIn()
  .catch(() => {})
  .finally(() =>
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </StrictMode>,
    ),
  )

// Umami's tracker, once the page has loaded: only in a production build with a website ID set.
initAnalytics()
