/**
 * Every localStorage key the app writes, under the `gitube:` prefix, in one place.
 *
 * Pure constants (vite.config.ts imports this through theme/boot.ts).
 */

/** The GitHub token: a personal access token pasted in, or the one "Sign in with GitHub" gave. */
export const TOKEN_STORAGE_KEY = 'gitube:token'
/**
 * Set while the token came from "Sign in with GitHub": its refresh token, when the two expire, and
 * the login it belongs to (src/auth/signIn.ts). Absent for a pasted token.
 */
export const SIGN_IN_SESSION_KEY = 'gitube:github-session'
/** sessionStorage, for the trip to GitHub and back: the sign-in's state, PKCE verifier and return address. */
export const SIGN_IN_PENDING_KEY = 'gitube:sign-in-pending'
/** The repo layout: 'metro', 'organic' or 'coral'. */
export const LAYOUT_STORAGE_KEY = 'gitube:layout'
/** The colour theme's id. */
export const THEME_STORAGE_KEY = 'gitube:theme'
/** The music box switch: 'on' or 'off'. */
export const SOUND_STORAGE_KEY = 'gitube:sound'

