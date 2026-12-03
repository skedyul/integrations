import type {
  WebhookDefinition,
  WebhookHandler,
  WebhookRenewHandler,
  WebhookResponse,
} from 'skedyul'
import { communicationChannel, isRuntimeWebhookContext } from 'skedyul'
import { normalizeEmail } from '../lib/gmail/address'
import {
  findMailboxRegistration,
  gmailClient,
  laterHistoryId,
  parseMailboxState,
  saveMailboxState,
  startGmailWatch,
  tokensMatch,
  type GmailMailboxState,
} from '../lib/gmail/mailbox'
import { parsePushNotification } from '../lib/gmail/pubsub'
import { syncGmailMailbox } from '../lib/gmail/sync'
import { getAuthenticatedOAuthClient } from '../lib/google_client'
import type { GoogleInstallEnv } from '../lib/google_install_env'

/**
 * Gmail push (through the mailbox's Pub/Sub push subscription). The
 * notification only says the mailbox changed; we import everything new
 * since the stored history id, then store the new one. Pub/Sub retries a
 * non-2xx response with backoff.
 */
const gmailPushHandler: WebhookHandler = async (request, context): Promise<WebhookResponse> => {
  if (!isRuntimeWebhookContext(context)) {
    return { status: 500, body: { error: 'gmail_push needs an installation registration' } }
  }

  const registered = parseMailboxState(context.registration)
  if (!registered) {
    return { status: 404, body: { error: 'Unknown mailbox' } }
  }
  if (!tokensMatch(registered.token, request.query.token)) {
    context.log.warn('[Gmail] Push token mismatch')
    return { status: 403, body: { error: 'Invalid token' } }
  }

  const notification = parsePushNotification(request.body)
  if (!notification) {
    // Malformed: acknowledge so Pub/Sub does not keep retrying it.
    return { status: 200, body: { ok: true, action: 'ignored', reason: 'malformed' } }
  }
  if (normalizeEmail(notification.emailAddress) !== normalizeEmail(registered.email)) {
    return { status: 200, body: { ok: true, action: 'ignored', reason: 'other_mailbox' } }
  }

  // The registration context in the request may be older than the stored
  // one (another push moved the history id on): read the current state.
  const current = await findMailboxRegistration(registered.email)
  if (!current) {
    return { status: 200, body: { ok: true, action: 'ignored', reason: 'disconnected' } }
  }

  const channel = await communicationChannel.get(current.state.channel_id)
  if (!channel) {
    return { status: 200, body: { ok: true, action: 'ignored', reason: 'channel_removed' } }
  }

  const { client } = await getAuthenticatedOAuthClient(context.env as GoogleInstallEnv)
  const result = await syncGmailMailbox({
    gmail: gmailClient(client),
    state: current.state,
    channel: { id: channel.id, identifierValue: channel.identifierValue },
    log: context.log,
  })

  const historyId = laterHistoryId(current.state.history_id, result.historyId)
  await saveMailboxState(current.id, {
    ...current.state,
    ...(historyId ? { history_id: historyId } : {}),
    last_synced_at: new Date().toISOString(),
  })

  return {
    status: 200,
    body: {
      ok: true,
      imported: result.imported,
      duplicates: result.duplicates,
      skipped: result.skipped,
      failed: result.failed,
    },
  }
}

/**
 * Gmail stops a watch after 7 days. The platform calls this before the
 * registration's expiry: restart the watch on the same topic and return its
 * new expiry, after a catch-up sync. A mailbox that is no longer connected gives up its
 * registration. Token and rate-limit errors propagate so the platform
 * refreshes the token or retries.
 */
const renewGmailPush: WebhookRenewHandler = async ({ registration, env, log }) => {
  const state = parseMailboxState(registration.context)
  if (!state) return { delete: true }
  if (!state.topic) return { expiresAt: null }

  const channel = await communicationChannel.get(state.channel_id)
  if (!channel) return { delete: true }

  const { client } = await getAuthenticatedOAuthClient(env as GoogleInstallEnv)
  const gmail = gmailClient(client)
  const watch = await startGmailWatch(gmail, state.topic)

  // Catch up on anything a missed push would have brought.
  let historyId = state.history_id
  try {
    const result = await syncGmailMailbox({
      gmail,
      state,
      channel: { id: channel.id, identifierValue: channel.identifierValue },
      log,
    })
    historyId = laterHistoryId(state.history_id, result.historyId)
  } catch (error) {
    log.warn('[Gmail] Renewal catch-up sync failed:', error)
  }

  const next: GmailMailboxState = {
    ...state,
    ...(historyId ? { history_id: historyId } : {}),
    ...(watch.expiration ? { watch_expiration: watch.expiration } : {}),
  }
  return {
    expiresAt: watch.expiration ?? null,
    context: { ...next },
  }
}

export const gmailPushRegistry: WebhookDefinition = {
  name: 'gmail_push',
  description:
    'Receives Gmail push notifications for one mailbox (through its Pub/Sub push subscription), checks the URL token, and imports new mail since the stored history id as email messages. The platform restarts the 7-day Gmail watch through renew.',
  methods: ['POST'],
  type: 'WEBHOOK',
  handler: gmailPushHandler,
  renew: renewGmailPush,
}
