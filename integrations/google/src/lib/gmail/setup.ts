/**
 * Gmail's place in Settings → Communication: the Google connection (with
 * whether Gmail is allowed), and connecting the mailbox as a channel.
 * Reporting is best effort: a platform without the channelSetup API must
 * not break a tool.
 */
import { channelSetup } from 'skedyul'
import type { OAuth2Client } from 'google-auth-library'
import { withInstallationScope } from '../installation_scope'
import { getGoogleConnectionFromEnv, type GoogleInstallEnv } from '../google_install_env'
import { parseEnabledServices } from '../../services/scopes'
import { ensureGmailMailbox, findMailboxRegistration, type GmailMailboxState } from './mailbox'
import type { PubSubEnv } from './pubsub'

/** The `connection` handle on the Gmail channel's setup section. */
export const GOOGLE_CONNECTION = 'google'

type Log = {
  info: (message: string, ...args: unknown[]) => void
  warn: (message: string, ...args: unknown[]) => void
}

export function gmailDeliveryNote(state: GmailMailboxState | null): string | null {
  if (!state) return null
  return state.topic ? 'New mail arrives within seconds (Gmail push).' : null
}

/** Report the Google connection and the mailbox. Never throws. */
export async function syncGmailChannelSetup(env: GoogleInstallEnv): Promise<void> {
  try {
    const connection = getGoogleConnectionFromEnv(env)
    const services = parseEnabledServices(env.GOOGLE_ENABLED_SERVICES)
    if (!connection.connected) {
      await channelSetup.setConnection({
        connection: GOOGLE_CONNECTION,
        state: connection.status === 'error' ? 'expired' : 'not_connected',
        accountName: connection.email || null,
        note: 'Connect your Google account to use its Gmail mailbox in Threads.',
      })
      return
    }
    const mailbox = services.includes('gmail') ? await findMailboxRegistration() : null
    await channelSetup.setConnection({
      connection: GOOGLE_CONNECTION,
      state: 'connected',
      accountName: connection.email || null,
      accountDetail: mailbox ? gmailDeliveryNote(mailbox.state) : null,
      grantedPermissions: services,
      note: services.includes('gmail')
        ? mailbox
          ? null
          : 'Gmail is allowed but the mailbox is not connected yet. Connect Gmail to finish.'
        : 'Allow Gmail to send and receive email from this account in Threads.',
      attributes: {
        email: connection.email,
        delivery: mailbox ? (mailbox.state.topic ? 'push' : 'stopped') : null,
        last_synced_at: mailbox?.state.last_synced_at ?? null,
      },
    })
  } catch (error) {
    console.warn('[Gmail] Could not report channel setup:', error)
  }
}

/** After OAuth granted Gmail: create the channel and start receiving mail. */
export async function connectGmailAfterOAuth(input: {
  auth: OAuth2Client
  appInstallationId: string
  log: Log
}): Promise<boolean> {
  try {
    const result = await withInstallationScope(input.appInstallationId, () =>
      ensureGmailMailbox({
        auth: input.auth,
        env: process.env as PubSubEnv,
        appInstallationId: input.appInstallationId,
      }),
    )
    input.log.info('[Gmail] Mailbox connected', {
      channelId: result.channel.id,
      topic: result.registration.state.topic,
    })
    return true
  } catch (error) {
    input.log.warn('[Gmail] Could not connect the mailbox after OAuth:', error)
    return false
  }
}
