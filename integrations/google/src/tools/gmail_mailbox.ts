import type { ToolDefinition } from 'skedyul'
import { communicationChannel, isRuntimeContext, z } from 'skedyul'
import { buildGoogleInstallOAuthUrl } from '../lib/google_oauth_redirect'
import {
  getAuthenticatedOAuthClient,
  getOAuthClientWithInlineRefresh,
} from '../lib/google_client'
import type { GoogleInstallEnv } from '../lib/google_install_env'
import {
  GmailPushNotConfiguredError,
  ensureGmailMailbox,
  findMailboxRegistration,
  gmailClient,
  laterHistoryId,
  saveMailboxState,
  stopGmailMailbox,
} from '../lib/gmail/mailbox'
import type { PubSubEnv } from '../lib/gmail/pubsub'
import { gmailDeliveryNote, syncGmailChannelSetup } from '../lib/gmail/setup'
import { syncGmailMailbox } from '../lib/gmail/sync'
import { parseEnabledServices } from '../services/scopes'
import {
  createSuccessResponse,
  createValidationError,
  googleToolFailure,
} from '../lib/response'

const EmptyInput = z.object({})
const MessageOutput = z.object({ message: z.string() })
type EmptyInputT = z.infer<typeof EmptyInput>
type MessageOutputT = z.infer<typeof MessageOutput>

function pubsubEnv(env: Record<string, string | undefined>): PubSubEnv {
  return {
    GMAIL_PUBSUB_PROJECT_ID: env.GMAIL_PUBSUB_PROJECT_ID,
    GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON: env.GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON,
  }
}

/**
 * Connect the Google account's Gmail mailbox as a channel. Sends the person
 * to Google first when Gmail is not allowed yet (the callback then connects
 * the mailbox); otherwise connects or repairs it here.
 */
export const connectGmailRegistry: ToolDefinition<EmptyInputT, MessageOutputT> = {
  name: 'connect_gmail',
  label: 'Connect Gmail',
  ui: { title: 'Connected Gmail', activeTitle: 'Connecting Gmail', opaque: true },
  description:
    'Connect the Google account’s Gmail mailbox as a communication channel. Redirects to Google to allow Gmail when needed.',
  inputSchema: EmptyInput,
  outputSchema: MessageOutput,
  handler: async (_input, context) => {
    if (!isRuntimeContext(context)) {
      return createValidationError('This tool can only be called in a runtime context')
    }
    const env = context.env as GoogleInstallEnv
    const services = parseEnabledServices(env.GOOGLE_ENABLED_SERVICES)
    if (!env.GOOGLE_REFRESH_TOKEN || !services.includes('gmail')) {
      const oauthUrl = buildGoogleInstallOAuthUrl({
        env,
        appHandle: 'google',
        appInstallationId: context.appInstallationId,
        workplace: context.workplace,
        services: [...new Set([...services, 'gmail' as const])],
      })
      return createSuccessResponse(
        { message: 'Redirecting to Google to allow Gmail' },
        { effect: { redirect: oauthUrl } },
      )
    }

    try {
      const { client } = await getAuthenticatedOAuthClient(env)
      const result = await ensureGmailMailbox({
        auth: client,
        env: pubsubEnv(context.env),
        appInstallationId: context.appInstallationId,
      })
      await syncGmailChannelSetup(env)
      return createSuccessResponse({
        message: `Gmail ${result.channel.identifierValue} is connected. ${gmailDeliveryNote(result.registration.state) ?? ''}`.trim(),
      })
    } catch (error) {
      if (error instanceof GmailPushNotConfiguredError) return createValidationError(error.message)
      return googleToolFailure(error)
    }
  },
}

/** Stop receiving the mailbox's mail. The channel and its conversations stay. */
export const disconnectGmailRegistry: ToolDefinition<EmptyInputT, MessageOutputT> = {
  name: 'disconnect_gmail',
  label: 'Disconnect Gmail',
  ui: { title: 'Disconnected Gmail', activeTitle: 'Disconnecting Gmail', opaque: true },
  description:
    'Stop importing mail from the connected Gmail mailbox (stops Gmail push). Existing conversations stay.',
  inputSchema: EmptyInput,
  outputSchema: MessageOutput,
  handler: async (_input, context) => {
    if (!isRuntimeContext(context)) {
      return createValidationError('This tool can only be called in a runtime context')
    }
    const registration = await findMailboxRegistration()
    if (!registration) {
      return createSuccessResponse({ message: 'Gmail is not connected' })
    }
    let auth = null
    try {
      auth = await getOAuthClientWithInlineRefresh(context.env as GoogleInstallEnv)
    } catch (error) {
      context.log.warn('[Gmail] Could not authorize to stop the watch:', error)
    }
    await stopGmailMailbox({
      auth,
      env: pubsubEnv(context.env),
      registration,
      log: { warn: (m: string, ...a: unknown[]) => context.log.warn(m, ...a) },
    })
    await syncGmailChannelSetup(context.env as GoogleInstallEnv)
    return createSuccessResponse({
      message: `Stopped importing mail from ${registration.state.email}`,
    })
  },
}

const SyncOutput = z.object({
  imported: z.number(),
  duplicates: z.number(),
  skipped: z.number(),
  failed: z.number(),
})
type SyncOutputT = z.infer<typeof SyncOutput>

/**
 * Import new mail since the last sync, by hand: a catch-up after an outage.
 * Push (gmail_push) and its renewal do this on their own.
 */
export const gmailSyncRegistry: ToolDefinition<EmptyInputT, SyncOutputT> = {
  name: 'gmail_sync',
  label: 'Sync Gmail',
  ui: { title: 'Synced Gmail', activeTitle: 'Syncing Gmail' },
  description: 'Import new mail from the connected Gmail mailbox since the last sync.',
  inputSchema: EmptyInput,
  outputSchema: SyncOutput,
  handler: async (_input, context) => {
    if (!isRuntimeContext(context)) {
      return createValidationError('This tool can only be called in a runtime context')
    }
    const registration = await findMailboxRegistration()
    if (!registration) {
      return createSuccessResponse({ imported: 0, duplicates: 0, skipped: 0, failed: 0 })
    }
    const channel = await communicationChannel.get(registration.state.channel_id)
    if (!channel) {
      return createSuccessResponse({ imported: 0, duplicates: 0, skipped: 0, failed: 0 })
    }
    try {
      const { client } = await getAuthenticatedOAuthClient(context.env as GoogleInstallEnv)
      const result = await syncGmailMailbox({
        gmail: gmailClient(client),
        state: registration.state,
        channel: { id: channel.id, identifierValue: channel.identifierValue },
        log: {
          info: (m: string, ...a: unknown[]) => context.log(m, ...a),
          warn: (m: string, ...a: unknown[]) => context.log.warn(m, ...a),
        },
      })
      const historyId = laterHistoryId(registration.state.history_id, result.historyId)
      await saveMailboxState(registration.id, {
        ...registration.state,
        ...(historyId ? { history_id: historyId } : {}),
        last_synced_at: new Date().toISOString(),
      })
      return createSuccessResponse({
        imported: result.imported,
        duplicates: result.duplicates,
        skipped: result.skipped,
        failed: result.failed,
      })
    } catch (error) {
      return googleToolFailure(error)
    }
  },
}

/** Runs when Settings → Communication opens: reports the Google connection. */
export const syncGmailSetupRegistry: ToolDefinition<EmptyInputT, MessageOutputT> = {
  name: 'sync_gmail_setup',
  label: 'Refresh Gmail setup',
  ui: { title: 'Refreshed Gmail setup', activeTitle: 'Refreshing Gmail setup', opaque: true },
  description: 'Report the Google connection and Gmail mailbox to Communication settings.',
  inputSchema: EmptyInput,
  outputSchema: MessageOutput,
  handler: async (_input, context) => {
    if (!isRuntimeContext(context)) {
      return createValidationError('This tool can only be called in a runtime context')
    }
    await syncGmailChannelSetup(context.env as GoogleInstallEnv)
    return createSuccessResponse({ message: 'Gmail setup refreshed' })
  },
}
