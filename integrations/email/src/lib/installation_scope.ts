import { getConfig, runWithConfig, token } from 'skedyul'
import { tokenAppVersion } from './token_version'

const INSTALLATION_TOKEN_PREFIX = 'sk_wkp_'

/** The installation runs another version of this app (Dev and Prod are versions). */
export class OtherAppVersionError extends Error {
  constructor() {
    super('The installation belongs to another version of this app')
    this.name = 'OtherAppVersionError'
  }
}

/**
 * Run `fn` with an installation-scoped (`sk_wkp_`) token.
 *
 * Nesting-safe: `token.exchange` is only accepted for `sk_app_`/`sk_prv_` tokens, so
 * when the caller already holds an installation-scoped token the exchange is skipped
 * rather than rejected by the Core API. Webhook handlers always run with a `sk_wkp_`
 * token when their registration carries an `appInstallationId`.
 *
 * Throws `OtherAppVersionError` when the installation runs another version. The
 * exchange succeeds for those, but the token names their version and is signed
 * with this one's key, so the Core API refuses every call made with it.
 */
export async function withInstallationScope<T>(
  appInstallationId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const config = getConfig()

  if (config.apiToken?.startsWith(INSTALLATION_TOKEN_PREFIX)) {
    return fn()
  }

  const { token: scopedToken } = await token.exchangeRaw(appInstallationId)
  const ownVersion = tokenAppVersion(config.apiToken)
  const installedVersion = tokenAppVersion(scopedToken)
  if (ownVersion && installedVersion && ownVersion !== installedVersion) {
    throw new OtherAppVersionError()
  }
  return runWithConfig({ ...config, apiToken: scopedToken }, fn)
}
