/**
 * The app version a Skedyul token names (its `avi` claim), or null for a token
 * that carries none, such as a long-lived `sk_app_` token.
 *
 * Reads the claim only. The Core API is what verifies the token.
 */
export function tokenAppVersion(apiToken: string | undefined): string | null {
  const jwt = apiToken?.match(/^sk_(?:prv|wkp)_(.+)$/)?.[1]
  const payload = jwt?.split('.')[1]
  if (!payload) return null
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof claims?.avi === 'string' && claims.avi ? claims.avi : null
  } catch {
    return null
  }
}
