/** Types for gitube-auth.mjs, which runs on the VPS as plain JavaScript. */
export declare const TOKEN_URL: string
export declare const MAX_BODY_BYTES: number

export interface HelperRequest {
  method: string
  path: string
  origin: string | undefined
  contentType: string | undefined
  body: string
}

export interface HelperConfig {
  clientId: string
  clientSecret: string
  allowedOrigins: readonly string[]
  fetchImpl?: typeof fetch
}

export declare function handle(request: HelperRequest, config: HelperConfig): Promise<{ status: number; body: Record<string, unknown> }>

export declare function configFromEnv(env: Record<string, string | undefined>): {
  clientId: string
  clientSecret: string
  allowedOrigins: string[]
  port: number
}
