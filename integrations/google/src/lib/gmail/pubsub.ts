/**
 * Gmail push goes through Cloud Pub/Sub: `users.watch` publishes to a
 * topic, and a push subscription on it POSTs to our webhook URL.
 *
 * Each mailbox gets its own topic and subscription, so a notification only
 * ever reaches that mailbox's installation. They live in the app's own
 * Google Cloud project (`GMAIL_PUBSUB_PROJECT_ID`), managed with the
 * service account in `GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON`, which needs the
 * Pub/Sub Admin role there.
 */
import { createHash } from 'node:crypto'
import { google, type pubsub_v1 } from 'googleapis'

/** Gmail's own publisher, which must be allowed to publish to the topic. */
export const GMAIL_PUSH_PUBLISHER = 'serviceAccount:gmail-api-push@system.gserviceaccount.com'

export interface PubSubConfig {
  projectId: string
  credentials: Record<string, unknown>
}

export interface PubSubEnv {
  GMAIL_PUBSUB_PROJECT_ID?: string
  GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON?: string
}

/** Null when push is not configured (Gmail cannot be connected then). */
export function readPubSubConfig(env: PubSubEnv): PubSubConfig | null {
  const projectId = (env.GMAIL_PUBSUB_PROJECT_ID || process.env.GMAIL_PUBSUB_PROJECT_ID || '').trim()
  const json = env.GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON || process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON
  if (!projectId || !json) return null
  try {
    const credentials = JSON.parse(json) as Record<string, unknown>
    if (typeof credentials.client_email !== 'string' || typeof credentials.private_key !== 'string') {
      console.warn('[Gmail] GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON is not a service account key')
      return null
    }
    return { projectId, credentials }
  } catch {
    console.warn('[Gmail] GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON is not valid JSON')
    return null
  }
}

/**
 * Resource ids for one mailbox: `gmail-<hash>` keeps the address out of
 * resource names and inside Pub/Sub's naming rules.
 */
export function mailboxResourceIds(
  projectId: string,
  appInstallationId: string,
  email: string,
): { topic: string; subscription: string } {
  const hash = createHash('sha256')
    .update(`${appInstallationId}:${email.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 24)
  return {
    topic: `projects/${projectId}/topics/gmail-${hash}`,
    subscription: `projects/${projectId}/subscriptions/gmail-${hash}`,
  }
}

function pubsubClient(config: PubSubConfig): pubsub_v1.Pubsub {
  const auth = new google.auth.GoogleAuth({
    credentials: config.credentials,
    projectId: config.projectId,
    scopes: ['https://www.googleapis.com/auth/pubsub'],
  })
  return google.pubsub({ version: 'v1', auth })
}

function statusOf(error: unknown): number | undefined {
  const e = error as { code?: unknown; status?: unknown; response?: { status?: unknown } }
  const status = e?.response?.status ?? e?.status ?? e?.code
  return typeof status === 'number' ? status : undefined
}

/**
 * Create (or update) the mailbox's topic and push subscription, pointing
 * at `pushEndpoint`. Safe to call again: existing ones are reused.
 */
export async function ensureMailboxPubSub(
  config: PubSubConfig,
  ids: { topic: string; subscription: string },
  pushEndpoint: string,
): Promise<void> {
  const client = pubsubClient(config)

  try {
    await client.projects.topics.create({ name: ids.topic, requestBody: {} })
  } catch (error) {
    if (statusOf(error) !== 409) throw error
  }

  const policy = (await client.projects.topics.getIamPolicy({ resource: ids.topic })).data
  const bindings = policy.bindings ?? []
  const publisher = bindings.find((b) => b.role === 'roles/pubsub.publisher')
  if (!publisher?.members?.includes(GMAIL_PUSH_PUBLISHER)) {
    const next = publisher
      ? bindings.map((b) =>
          b === publisher ? { ...b, members: [...(b.members ?? []), GMAIL_PUSH_PUBLISHER] } : b,
        )
      : [...bindings, { role: 'roles/pubsub.publisher', members: [GMAIL_PUSH_PUBLISHER] }]
    await client.projects.topics.setIamPolicy({
      resource: ids.topic,
      requestBody: { policy: { ...policy, bindings: next } },
    })
  }

  const subscription: pubsub_v1.Schema$Subscription = {
    topic: ids.topic,
    pushConfig: { pushEndpoint },
    ackDeadlineSeconds: 60,
    // Keep undelivered pushes for a day; the next sync catches up anyway.
    messageRetentionDuration: '86400s',
    expirationPolicy: { ttl: '' },
    retryPolicy: { minimumBackoff: '10s', maximumBackoff: '600s' },
  }
  try {
    await client.projects.subscriptions.create({ name: ids.subscription, requestBody: subscription })
  } catch (error) {
    if (statusOf(error) !== 409) throw error
    await client.projects.subscriptions.modifyPushConfig({
      subscription: ids.subscription,
      requestBody: { pushConfig: { pushEndpoint } },
    })
  }
}

/** Delete the mailbox's subscription and topic. Missing ones are fine. */
export async function deleteMailboxPubSub(
  config: PubSubConfig,
  ids: { topic: string; subscription: string },
): Promise<void> {
  const client = pubsubClient(config)
  for (const remove of [
    () => client.projects.subscriptions.delete({ subscription: ids.subscription }),
    () => client.projects.topics.delete({ topic: ids.topic }),
  ]) {
    try {
      await remove()
    } catch (error) {
      if (statusOf(error) !== 404) throw error
    }
  }
}

/** The JSON Gmail publishes: `{ emailAddress, historyId }`. */
export function parsePushNotification(
  body: unknown,
): { emailAddress: string; historyId: string } | null {
  let parsed: unknown = body
  if (Buffer.isBuffer(parsed)) parsed = parsed.toString('utf8')
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return null
    }
  }
  const data = (parsed as { message?: { data?: unknown } } | null)?.message?.data
  if (typeof data !== 'string') return null
  try {
    const decoded = JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as {
      emailAddress?: unknown
      historyId?: unknown
    }
    if (typeof decoded.emailAddress !== 'string') return null
    const historyId =
      typeof decoded.historyId === 'number' || typeof decoded.historyId === 'string'
        ? String(decoded.historyId)
        : null
    if (!historyId) return null
    return { emailAddress: decoded.emailAddress, historyId }
  } catch {
    return null
  }
}
