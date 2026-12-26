import { communicationChannel } from 'skedyul'
import type {
  WebhookContext,
  WebhookRequest,
  WebhookResponse,
  WebhookDefinition,
  CommunicationChannelLifecycleContext,
  WebhookLifecycleResult,
} from 'skedyul'
import { createEmailProvider, type EmailEnv } from '../lib/email_provider'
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
 * 4. receiveMessage (pre-generates messageId)
 * 5. processAttachments → file.upload
 * 6. attachFilesToMessage (race-free; emits thread.attachment.received)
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

  // File operations need a workplace-scoped token. Installation-scoped webhook
  // invocations already have one, so withInstallationScope skips the exchange.
  try {
    const result = await withInstallationScope(
      channel.appInstallationId,
      async () => {
        // Capture message first so we have a stable platform messageId.
        // With an envelope, the platform threads it by its email conversation.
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
        const messageResult = envelope
          ? await receiveEnvelopeMessage({
              communicationChannelId: channel.id,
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
              ...(inboundEmail.attachments.length > 0
                ? { expectedAttachmentCount: inboundEmail.attachments.length }
                : {}),
            })
          : await communicationChannel.receiveMessage({
              communicationChannelId: channel.id,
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
              ...(inboundEmail.attachments.length > 0
                ? { expectedAttachmentCount: inboundEmail.attachments.length }
                : {}),
            })

        const messageId = messageResult.messageId

        if (inboundEmail.attachments.length > 0) {
          const attachments = await processAttachments({
            attachments: inboundEmail.attachments,
            messageId,
            provider,
          })

          console.log('[Email Webhook] Processed attachments:', attachments.length)

          if (attachments.length === 0) {
            // Fail the webhook so this is visible in Temporal. Timeouts already
            // retry via callWebhookActivity; a 200 with zero files hid the drop.
            throw new Error(
              `Failed to process all ${inboundEmail.attachments.length} email attachment(s)`,
            )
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
        }

        return messageResult
      },
    )

    console.log('[Email Webhook] Message created:', {
      channelId: channel.id,
      messageId: result.messageId,
      from: inboundEmail.from,
      to: inboundEmail.to,
    })
  } catch (err) {
    // Each version (Dev, Prod) has its own Mailgun route for the same domain, so
    // each gets every email. The version the channel is installed on saves it.
    if (err instanceof OtherAppVersionError) {
      console.log('[Email Webhook] Ignored: channel belongs to another app version', {
        channelId: channel.id,
      })
      return {
        status: 200,
        body: { success: true, ignored: 'other_app_version' },
      }
    }
    console.error('[Email Webhook] Failed to create message:', err)
    return {
      status: 500,
      body: { error: 'Failed to process email' },
    }
  }

  return {
    status: 200,
    body: { success: true },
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
