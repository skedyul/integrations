import { communicationChannel } from 'skedyul'
import type {
  WebhookContext,
  WebhookRequest,
  WebhookResponse,
  WebhookDefinition,
  CommunicationChannelLifecycleContext,
  WebhookLifecycleResult,
} from 'skedyul'
import {
  createEmailProvider,
  type EmailEnv,
  type EmailProvider,
  type InboundEmail,
} from '../lib/email_provider'
import { processAttachments } from '../lib/attachments'
import { OtherAppVersionError, withInstallationScope } from '../lib/installation_scope'
import { toReceiveEnvelope } from '../lib/envelope'
import { receiveEnvelopeMessage } from '../lib/receive_envelope'

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Lifecycle Hooks
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Called when a communication channel is created.
 * For Mailgun, webhook configuration is done at the domain level in the dashboard,
 * not per-address. This hook logs the event for visibility.
 */
async function handleCommunicationChannelCreated(
  context: CommunicationChannelLifecycleContext,
): Promise<WebhookLifecycleResult | null> {
  const { communicationChannel: channel, webhookUrl } = context

  console.log(
    `[Email Webhook] Channel created for ${channel.identifierValue}, webhook URL: ${webhookUrl}`,
  )

  // Mailgun routes are configured at the domain level (via setup_mailgun_routes),
  // not per-address. Return null to indicate no per-channel setup is needed.
  return null
}

/**
 * Called when a communication channel is deleted.
 */
async function handleCommunicationChannelDeleted(
  context: CommunicationChannelLifecycleContext,
): Promise<WebhookLifecycleResult | null> {
  const { communicationChannel: channel } = context

  console.log(`[Email Webhook] Channel deleted for ${channel.identifierValue}`)

  // Mailgun routes are managed at the domain level, no per-channel cleanup needed
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Handler
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handle incoming emails from the email provider.
 *
 * Flow:
 * 1. Verify webhook signature
 * 2. Parse inbound email data
 * 3. Find communication channel by recipient address
 * 4. receiveMessage (pre-generates messageId) — failure here is a 500,
 *    except a channel on another app version, which is ignored with a 200
 * 5. processAttachments → file.upload          — failures from here on are
 * 6. attachFilesToMessage (race-free; emits     logged and returned as 200,
 *    thread.attachment.received)                since the email is captured
 */
async function handleReceiveEmail(
  request: WebhookRequest,
  context: WebhookContext,
): Promise<WebhookResponse> {
  const env = context.env as EmailEnv
  const signingSecret = env.MAILGUN_SIGNING_SECRET

  if (!signingSecret) {
    console.error('[Email Webhook] Missing MAILGUN_SIGNING_SECRET')
    return {
      status: 500,
      body: { error: 'Webhook signing secret not configured' },
    }
  }

  // Create provider instance
  const provider = createEmailProvider(env, context.log)

  // Verify webhook signature
  const isValid = await provider.verifyWebhook(request, signingSecret)
  if (!isValid) {
    console.warn('[Email Webhook] Invalid signature')
    return {
      status: 401,
      body: { error: 'Invalid webhook signature' },
    }
  }

  // Parse inbound email
  const inboundEmail = await provider.parseInboundEmail(request)

  console.log('[Email Webhook] Received email:', {
    from: inboundEmail.from,
    to: inboundEmail.to,
    subject: inboundEmail.subject,
    attachmentCount: inboundEmail.attachments.length,
    attachmentBytes: inboundEmail.attachments.reduce(
      (sum, attachment) => sum + (attachment.size || 0),
      0,
    ),
  })

  // Find communication channel by recipient email
  const channels = await communicationChannel.list({
    filter: { identifierValue: inboundEmail.to },
    limit: 1,
  })

  if (channels.length === 0) {
    console.log(`[Email Webhook] No channel found for ${inboundEmail.to}`)
    return {
      status: 404,
      body: { error: 'Communication channel not found' },
    }
  }

  const channel = channels[0]

  const logContext = {
    appVersionId: context.app?.versionId,
    channelId: channel.id,
    appInstallationId: channel.appInstallationId,
    remoteId: inboundEmail.messageId || undefined,
    from: inboundEmail.from,
    to: inboundEmail.to,
  }

  // File operations need a workplace-scoped token. Installation-scoped webhook
  // invocations already have one, so withInstallationScope skips the exchange.
  //
  // Two stages, failing differently:
  // - capture (token scope + receiveMessage): if this fails the email was NOT
  //   recorded by this invocation, so return 500 with the cause.
  // - post-capture (attachments): the message already exists, so a failure here
  //   is logged and reported in the body but must not turn into a 500. A 500
  //   would mark a received email as failed and invite a provider retry, and
  //   receiveMessage has no hard uniqueness guarantee on remoteId.
  let outcome: CaptureOutcome
  try {
    outcome = await withInstallationScope(channel.appInstallationId, async () => {
      let messageId: string
      try {
        messageId = (await captureMessage(inboundEmail, channel.id)).messageId
      } catch (err) {
        throw new CaptureError('receive_message', err)
      }

      console.log('[Email Webhook] Message captured:', { ...logContext, messageId })

      const attachmentError = await linkAttachments(inboundEmail, messageId, provider)
      return { messageId, attachmentError }
    })
  } catch (err) {
    // Each version (Dev, Prod) has its own Mailgun route for the same domain, so
    // each gets every email. The version the channel is installed on saves it.
    if (err instanceof OtherAppVersionError) {
      console.log('[Email Webhook] Ignored: channel belongs to another app version', logContext)
      return {
        status: 200,
        body: { success: true, ignored: 'other_app_version' },
      }
    }
    // withInstallationScope's token exchange runs before receiveMessage.
    const stage = err instanceof CaptureError ? err.stage : 'installation_scope'
    const cause = err instanceof CaptureError ? err.cause : err
    const detail = errorMessage(cause)
    console.error('[Email Webhook] Failed to capture email:', { ...logContext, stage, detail }, cause)
    return {
      status: 500,
      body: { error: 'Failed to process email', stage, detail },
    }
  }

  if (outcome.attachmentError) {
    console.error('[Email Webhook] Email captured but attachments failed:', {
      ...logContext,
      messageId: outcome.messageId,
      detail: outcome.attachmentError,
    })
    return {
      status: 200,
      body: {
        success: true,
        messageId: outcome.messageId,
        attachmentError: outcome.attachmentError,
      },
    }
  }

  return {
    status: 200,
    body: { success: true, messageId: outcome.messageId },
  }
}

type CaptureOutcome = { messageId: string; attachmentError?: string }

type CaptureStage = 'installation_scope' | 'receive_message'

class CaptureError extends Error {
  readonly stage: CaptureStage
  override readonly cause: unknown

  constructor(stage: CaptureStage, cause: unknown) {
    super(`${stage}: ${errorMessage(cause)}`)
    this.name = 'CaptureError'
    this.stage = stage
    this.cause = cause
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Capture the message so we have a stable platform messageId.
 * With an envelope, the platform threads it by its email conversation.
 */
async function captureMessage(
  inboundEmail: InboundEmail,
  communicationChannelId: string,
): Promise<{ messageId: string }> {
  const headers = inboundEmail.headers ?? {}
  const envelope = toReceiveEnvelope({
    from: headers.From ?? inboundEmail.from,
    to: headers.To ?? inboundEmail.to,
    cc: headers.Cc,
    subject: inboundEmail.subject,
    messageId: headers['Message-Id'] ?? inboundEmail.messageId,
    inReplyTo: headers['In-Reply-To'],
    references: headers.References,
  })
  const expected =
    inboundEmail.attachments.length > 0
      ? { expectedAttachmentCount: inboundEmail.attachments.length }
      : {}

  if (envelope) {
    return receiveEnvelopeMessage({
      communicationChannelId,
      from: inboundEmail.from,
      to: inboundEmail.to,
      message: {
        message: inboundEmail.textBody,
        ...(inboundEmail.htmlBody ? { contentRaw: inboundEmail.htmlBody } : {}),
        ...(inboundEmail.subject ? { title: inboundEmail.subject } : {}),
        remoteId: inboundEmail.messageId || envelope.messageId || '',
      },
      remoteId: inboundEmail.messageId || envelope.messageId || '',
      envelope,
      ...expected,
    })
  }

  return communicationChannel.receiveMessage({
    communicationChannelId,
    from: inboundEmail.from,
    message: {
      message: inboundEmail.textBody,
      contentRaw: inboundEmail.htmlBody,
      title: inboundEmail.subject,
      remoteId: inboundEmail.messageId || undefined,
      // Create new chat for each email thread (emails are standalone)
      newChat: true,
    },
    remoteId: inboundEmail.messageId || undefined,
    ...expected,
  })
}

/**
 * Upload attachments and link them to an already-captured message.
 * Never throws: returns an error description instead, because the message
 * itself has been received at this point.
 */
async function linkAttachments(
  inboundEmail: InboundEmail,
  messageId: string,
  provider: EmailProvider,
): Promise<string | undefined> {
  if (inboundEmail.attachments.length === 0) return undefined

  try {
    const attachments = await processAttachments({
      attachments: inboundEmail.attachments,
      messageId,
      provider,
    })

    console.log('[Email Webhook] Processed attachments:', attachments.length)

    if (attachments.length === 0) {
      return `Failed to process all ${inboundEmail.attachments.length} email attachment(s)`
    }

    const attachResult = await communicationChannel.attachFilesToMessage({
      messageId,
      attachments: attachments.map((a) => ({
        fileId: a.fileId,
        name: a.name,
        mimeType: a.mimeType,
        size: a.size,
      })),
    })
    console.log('[Email Webhook] Linked attachments:', attachResult.attachmentCount)

    if (attachments.length < inboundEmail.attachments.length) {
      return `Processed ${attachments.length} of ${inboundEmail.attachments.length} email attachment(s)`
    }
    return undefined
  } catch (err) {
    return `Failed to link attachments: ${errorMessage(err)}`
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Registry Export
// ─────────────────────────────────────────────────────────────────────────────

export const receiveEmailRegistry: WebhookDefinition = {
  name: 'receive_email',
  description: 'Receives incoming emails from the email provider webhook',
  methods: ['POST'],
  handler: handleReceiveEmail,
  onCommunicationChannelCreated: handleCommunicationChannelCreated,
  onCommunicationChannelDeleted: handleCommunicationChannelDeleted,
}
