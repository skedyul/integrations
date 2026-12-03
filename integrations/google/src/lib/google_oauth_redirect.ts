import { buildGoogleOAuthUrl, requireGoogleOAuthConfig } from './google_client'
import {
  buildOAuthRedirectUri,
  type GoogleInstallEnv,
} from './google_install_env'
import { getOAuthScopesForServices, parseEnabledServices } from '../services/scopes'
import type { GoogleService } from '../services/types'

const GOOGLE_APP_HANDLE = 'google'

export function inferGoogleVersionHandle(env: GoogleInstallEnv): string {
  const redirect = env.GOOGLE_OAUTH_REDIRECT_URI || ''
  const match = redirect.match(/\/api\/callbacks\/oauth\/google\/([^/?#]+)/)
  if (match?.[1]) {
    return match[1]
  }
  return 'prod'
}

export function buildGoogleInstallOAuthUrl(options: {
  env: GoogleInstallEnv
  appHandle?: string
  appVersionHandle?: string
  appInstallationId: string
  workplace: { id: string; subdomain: string }
  /** Services to authorize. Default: the ones already enabled, so a reconnect keeps them. */
  services?: GoogleService[]
}): string {
  const services = [
    ...new Set(options.services ?? parseEnabledServices(options.env.GOOGLE_ENABLED_SERVICES)),
  ]
  const appHandle = options.appHandle || GOOGLE_APP_HANDLE
  const appVersionHandle = options.appVersionHandle || inferGoogleVersionHandle(options.env)
  const oauthConfig = requireGoogleOAuthConfig(options.env)
  const redirectUri = buildOAuthRedirectUri(options.env, appHandle, appVersionHandle)
  const state = Buffer.from(
    JSON.stringify({
      appInstallationId: options.appInstallationId,
      workplace: options.workplace,
      app: {
        handle: appHandle,
        versionHandle: appVersionHandle,
      },
      services,
    }),
  ).toString('base64')

  return buildGoogleOAuthUrl({
    config: {
      ...oauthConfig,
      redirectUri,
    },
    state,
    scopes: getOAuthScopesForServices(services),
  })
}
