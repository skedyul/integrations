import { setup } from 'skedyul'
import type { OAuthCallbackContext, OAuthCallbackResult } from 'skedyul'
import { connectGmailAfterOAuth } from '../../lib/gmail/setup'
import {
  createOAuth2Client,
  exchangeCodeForTokens,
  fetchGoogleAccountEmail,
  requireGoogleOAuthConfig,
  tokenSetToInstallEnv,
} from '../../lib/google_client'
import { buildOAuthRedirectUri } from '../../lib/google_install_env'
import { parseEnabledServices, servicesGrantedBy } from '../../services/scopes'
import type { GoogleService } from '../../services/types'

export default async function oauthCallback(
  ctx: OAuthCallbackContext,
): Promise<OAuthCallbackResult> {
  const { request } = ctx
  const query = request.query

  if (query.error) {
    const errorDescription = query.error_description || query.error
    throw new Error(`OAuth error: ${errorDescription}`)
  }

  const code = query.code
  if (!code) {
    throw new Error('Missing authorization code in OAuth callback')
  }

  let appInstallationId: string | undefined
  let appHandle: string | undefined
  let appVersionHandle: string | undefined
  let requestedServices: GoogleService[] = parseEnabledServices(undefined)

  if (query.state) {
    try {
      const stateData = JSON.parse(
        Buffer.from(query.state, 'base64').toString('utf-8'),
      ) as {
        appInstallationId?: string
        app?: { handle?: string; versionHandle?: string }
        services?: unknown
      }
      appInstallationId = stateData.appInstallationId
      appHandle = stateData.app?.handle
      appVersionHandle = stateData.app?.versionHandle
      if (Array.isArray(stateData.services)) {
        requestedServices = parseEnabledServices(JSON.stringify(stateData.services))
      }
    } catch {
      throw new Error('Invalid state parameter: failed to decode')
    }
  }

  if (!appInstallationId) {
    throw new Error('Missing appInstallationId in state parameter')
  }

  if (!appHandle || !appVersionHandle) {
    throw new Error('Missing app handle or version handle in state parameter')
  }

  const oauthConfig = requireGoogleOAuthConfig({
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  })

  const redirectUri = buildOAuthRedirectUri(
    { SKEDYUL_API_URL: process.env.SKEDYUL_API_URL },
    appHandle,
    appVersionHandle,
  )

  ctx.log.info(`[Google OAuth] Processing callback for installation ${appInstallationId}`)

  try {
    const tokens = await exchangeCodeForTokens(
      {
        ...oauthConfig,
        redirectUri,
      },
      code,
    )
    const email = await fetchGoogleAccountEmail(tokens.accessToken)
    // The consent screen lets people untick a permission: keep only what
    // was granted (calendar stays, as before, for existing installs).
    const services = servicesGrantedBy(requestedServices, tokens.scopes ?? null)
    if (!services.includes('calendar')) services.unshift('calendar')

    if (services.includes('gmail')) {
      const auth = createOAuth2Client(oauthConfig)
      auth.setCredentials({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        expiry_date: tokens.expiryDate ?? undefined,
      })
      // Best-effort: "Connect Gmail" on the setup page repairs it.
      await connectGmailAfterOAuth({ auth, appInstallationId, log: ctx.log })
    } else if (requestedServices.includes('gmail')) {
      ctx.log.warn('[Google OAuth] Gmail was requested but its permission was not granted')
    }

    await setup.complete('connect_google')
    if (typeof setup.reconcile === 'function') {
      await setup.reconcile()
    }

    return {
      appInstallationId,
      env: tokenSetToInstallEnv(tokens, email, services),
    }
  } catch (error) {
    ctx.log.error('[Google OAuth] OAuth callback failed:', error)
    const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
    throw new Error(`Failed to complete Google OAuth: ${message}`)
  }
}
