/**
 * One connected Gmail mailbox per installation: its Skedyul channel, its
 * `gmail_push` webhook registration (which also holds the sync state), and
 * Gmail push through Pub/Sub. Freshness is event-driven: the platform renews
 * the 7-day Gmail watch through `gmail_push.renew`; the app owns no schedules.
 */
import { randomBytes } from 'node:crypto'
import { communicationChannel, webhook } from 'skedyul'
import { google, type gmail_v1 } from 'googleapis'
import type { OAuth2Client } from 'google-auth-library'
import { normalizeEmail } from './address'
import {
  deleteMailboxPubSub,
  ensureMailboxPubSub,
  mailboxResourceIds,
  readPubSubConfig,
  type PubSubEnv,
} from './pubsub'
import { parseMailboxState, pushEndpoint, type GmailMailboxState } from './state'

export {
  laterHistoryId,
  parseMailboxState,
  pushEndpoint,
  tokensMatch,
  type GmailMailboxState,
} from './state'

export const GMAIL_CHANNEL_HANDLE = 'gmail'
export const GMAIL_PUSH_WEBHOOK = 'gmail_push'

/** The app has no Pub/Sub project configured, so Gmail cannot push. */
export class GmailPushNotConfiguredError extends Error {
  constructor() {
    super(
      'Gmail push is not set up for this app: GMAIL_PUBSUB_PROJECT_ID and GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON are required.',
    )
    this.name = 'GmailPushNotConfiguredError'
  }
}

export interface MailboxRegistration {
  id: string
  url: string
  state: GmailMailboxState
}

export function gmailClient(auth: OAuth2Client): gmail_v1.Gmail {
  return google.gmail({ version: 'v1', auth })
}

export async function findMailboxRegistration(
  email?: string,
): Promise<MailboxRegistration | null> {
  const { webhooks } = await webhook.list({ name: GMAIL_PUSH_WEBHOOK })
  for (const item of webhooks) {
    const state = parseMailboxState(item.context)
    if (!state) continue
    if (email && normalizeEmail(state.email) !== normalizeEmail(email)) continue
    return { id: item.id, url: item.url, state }
  }
  return null
}

export async function saveMailboxState(
  registrationId: string,
  state: GmailMailboxState,
): Promise<void> {
  await webhook.update(registrationId, { context: { ...state } })
}

async function ensureGmailChannel(email: string): Promise<{ id: string; identifierValue: string }> {
  const existing = await communicationChannel.list({ filter: { identifierValue: email }, limit: 10 })
  const match = existing.find((c) => c.handle === GMAIL_CHANNEL_HANDLE)
  if (match) return { id: match.id, identifierValue: match.identifierValue }
  const created = await communicationChannel.create(GMAIL_CHANNEL_HANDLE, {
    name: email,
    identifierValue: email,
  })
  return { id: created.id, identifierValue: created.identifierValue }
}

/** Start (or restart) Gmail's watch on the mailbox. Returns the new expiry. */
export async function startGmailWatch(
  gmail: gmail_v1.Gmail,
  topic: string,
): Promise<{ historyId?: string; expiration?: string }> {
  const { data } = await gmail.users.watch({
    userId: 'me',
    requestBody: {
      topicName: topic,
      labelIds: ['INBOX', 'SENT'],
      labelFilterBehavior: 'include',
    },
  })
  const ms = Number(data.expiration)
  return {
    ...(data.historyId ? { historyId: String(data.historyId) } : {}),
    ...(Number.isFinite(ms) && ms > 0 ? { expiration: new Date(ms).toISOString() } : {}),
  }
}

export interface EnsureMailboxResult {
  channel: { id: string; identifierValue: string }
  registration: MailboxRegistration
  created: boolean
}

/**
 * Make the connected Google account's mailbox a Skedyul channel and start
 * receiving its mail. Safe to call again (after a reconnect, or to repair):
 * it reuses the channel and registration and keeps the sync position, so
 * nothing in between is skipped. Throws GmailPushNotConfiguredError when
 * the app has no Pub/Sub project.
 */
export async function ensureGmailMailbox(input: {
  auth: OAuth2Client
  env: PubSubEnv
  appInstallationId: string
}): Promise<EnsureMailboxResult> {
  const pubsub = readPubSubConfig(input.env)
  if (!pubsub) throw new GmailPushNotConfiguredError()

  const gmail = gmailClient(input.auth)
  const profile = (await gmail.users.getProfile({ userId: 'me' })).data
  const email = profile.emailAddress ? normalizeEmail(profile.emailAddress) : ''
  if (!email) throw new Error('Gmail did not return the mailbox address')

  const channel = await ensureGmailChannel(email)

  let registration = await findMailboxRegistration(email)
  const created = !registration
  if (!registration) {
    const state: GmailMailboxState = {
      email,
      channel_id: channel.id,
      token: randomBytes(24).toString('base64url'),
      ...(profile.historyId ? { history_id: String(profile.historyId) } : {}),
    }
    const made = await webhook.create(GMAIL_PUSH_WEBHOOK, { ...state })
    registration = { id: made.id, url: made.url, state }
  }

  const state: GmailMailboxState = {
    ...registration.state,
    channel_id: channel.id,
    history_id: registration.state.history_id ?? (profile.historyId ? String(profile.historyId) : undefined),
  }

  const ids = mailboxResourceIds(pubsub.projectId, input.appInstallationId, email)
  await ensureMailboxPubSub(pubsub, ids, pushEndpoint(registration.url, state.token))
  const watch = await startGmailWatch(gmail, ids.topic)
  state.topic = ids.topic
  state.subscription = ids.subscription
  if (watch.expiration) state.watch_expiration = watch.expiration
  // The platform renews the watch before it expires (gmail_push.renew).
  await webhook.update(registration.id, {
    context: { ...state },
    ...(watch.expiration ? { expiresAt: watch.expiration, autoRenew: true } : {}),
  })

  return { channel, registration: { ...registration, state }, created }
}

/**
 * Stop receiving the mailbox's mail: Gmail's watch, the Pub/Sub topic and
 * the registration. Each step is best-effort. The channel
 * and its conversations stay.
 */
export async function stopGmailMailbox(input: {
  auth: OAuth2Client | null
  env: PubSubEnv
  registration: MailboxRegistration
  log?: { warn: (message: string, ...args: unknown[]) => void }
}): Promise<void> {
  const warn = input.log?.warn ?? console.warn
  const { state } = input.registration
  if (input.auth && state.topic) {
    try {
      await gmailClient(input.auth).users.stop({ userId: 'me' })
    } catch (error) {
      warn('[Gmail] Could not stop the watch:', error)
    }
  }
  const pubsub = readPubSubConfig(input.env)
  if (pubsub && state.topic && state.subscription) {
    try {
      await deleteMailboxPubSub(pubsub, { topic: state.topic, subscription: state.subscription })
    } catch (error) {
      warn('[Gmail] Could not delete the Pub/Sub topic:', error)
    }
  }
  try {
    await webhook.delete(input.registration.id)
  } catch (error) {
    warn('[Gmail] Could not delete the push registration:', error)
  }
}
