import type { ToolDefinition } from 'skedyul'
import {
  isRuntimeContext,
  MessageSendInputSchema,
  MessageSendOutputSchema,
  z,
  type MessageSendOutput,
} from 'skedyul'
import type { EmailAddress } from '../lib/gmail/address'
import { gmailClient } from '../lib/gmail/mailbox'
import { buildMimeMessage, toGmailRaw, type MimeAttachment } from '../lib/gmail/mime'
import { getAuthenticatedOAuthClient } from '../lib/google_client'
import type { GoogleInstallEnv } from '../lib/google_install_env'
import {
  createSuccessResponse,
  createValidationError,
  googleToolFailure,
} from '../lib/response'

const EnvelopeAddressSchema = z.object({
  address: z.string(),
  name: z.string().optional(),
})

/**
 * Who an email goes to and what it replies to, set by the platform on
 * email-style threads. Not in the SDK's `MessageSendInput` yet.
 */
export const SendEnvelopeSchema = z.object({
  conversationId: z.string().optional(),
  subject: z.string().optional(),
  from: EnvelopeAddressSchema.optional(),
  to: z.array(EnvelopeAddressSchema).default([]),
  cc: z.array(EnvelopeAddressSchema).default([]),
  bcc: z.array(EnvelopeAddressSchema).default([]),
  messageId: z.string().optional(),
  inReplyTo: z.string().optional(),
  references: z.array(z.string()).optional(),
  replyToRemoteId: z.string().nullable().optional(),
})

export const SendGmailInputSchema = MessageSendInputSchema.extend({
  envelope: SendEnvelopeSchema.optional(),
})

export type SendGmailInput = z.infer<typeof SendGmailInputSchema>

/** The SDK's send output plus the Gmail thread, so the platform's thread learns it. */
export const SendGmailOutputSchema = MessageSendOutputSchema.extend({
  conversationId: z.string().optional(),
})
type SendGmailOutput = MessageSendOutput & { conversationId?: string }
type SendEnvelope = z.infer<typeof SendEnvelopeSchema>

const MAX_SUBJECT_FROM_BODY = 78

/** A subject for a first email that has none: its first line, shortened. */
export function subjectFromBody(content: string): string {
  const firstLine = content.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  if (!firstLine) return '(no subject)'
  return firstLine.length > MAX_SUBJECT_FROM_BODY
    ? `${firstLine.slice(0, MAX_SUBJECT_FROM_BODY - 1).trimEnd()}…`
    : firstLine
}

/** Gmail thread ids are hex; the platform uses `pending:` before the first send. */
export function gmailThreadIdFor(envelope: SendEnvelope | undefined): string | undefined {
  const id = envelope?.conversationId
  return id && /^[0-9a-f]+$/i.test(id) ? id : undefined
}

export interface ResolvedSend {
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  subject: string
  messageId?: string
  inReplyTo?: string
  references?: string[]
  threadId?: string
}

/** Recipients and headers: the envelope when the platform sent one, else the 1:1 recipient. */
export function resolveSend(input: SendGmailInput): ResolvedSend | { error: string } {
  const mailbox = input.channel.identifierValue.trim()
  const envelope = input.envelope
  const from = envelope?.from?.address ? envelope.from : { address: mailbox }

  if (envelope && envelope.to.length + envelope.cc.length + envelope.bcc.length > 0) {
    return {
      from,
      to: envelope.to,
      cc: envelope.cc,
      bcc: envelope.bcc,
      subject: envelope.subject?.trim() || input.message.title?.trim() || subjectFromBody(input.message.content),
      ...(envelope.messageId ? { messageId: envelope.messageId } : {}),
      ...(envelope.inReplyTo ? { inReplyTo: envelope.inReplyTo } : {}),
      ...(envelope.references?.length ? { references: envelope.references } : {}),
      ...(gmailThreadIdFor(envelope) ? { threadId: gmailThreadIdFor(envelope) } : {}),
    }
  }

  const recipient = input.recipient?.address ?? input.subscription?.identifierValue
  if (!recipient?.includes('@')) {
    return { error: 'No email recipient (expected envelope.to or recipient.address)' }
  }
  return {
    from,
    to: [{ address: recipient, ...(input.contact?.name ? { name: input.contact.name } : {}) }],
    cc: [],
    bcc: [],
    subject: envelope?.subject?.trim() || input.message.title?.trim() || subjectFromBody(input.message.content),
    ...(envelope?.messageId ? { messageId: envelope.messageId } : {}),
  }
}

async function fetchAttachments(
  attachments: SendGmailInput['message']['attachments'],
): Promise<MimeAttachment[]> {
  const out: MimeAttachment[] = []
  for (const att of attachments ?? []) {
    if (!att.url) throw new Error(`Attachment ${att.filename} has no URL`)
    const response = await fetch(att.url)
    if (!response.ok) {
      throw new Error(`Failed to fetch attachment ${att.filename}: ${response.status}`)
    }
    out.push({
      filename: att.filename,
      mimeType: att.mimeType || 'application/octet-stream',
      content: Buffer.from(await response.arrayBuffer()),
    })
  }
  return out
}

function statusOf(error: unknown): number | undefined {
  const e = error as { code?: unknown; status?: unknown; response?: { status?: unknown } }
  const status = e?.response?.status ?? e?.status ?? e?.code
  return typeof status === 'number' ? status : undefined
}

export const sendGmailRegistry: ToolDefinition<SendGmailInput, SendGmailOutput> = {
  name: 'send_gmail',
  label: 'Send Gmail',
  ui: { title: 'Sent email', activeTitle: 'Sending email' },
  description:
    'Send an email from the connected Gmail mailbox. Uses the envelope (to, cc, bcc, subject, reply headers) on email-style threads, else the 1:1 recipient. Replies stay in the Gmail thread.',
  inputSchema: SendGmailInputSchema,
  outputSchema: SendGmailOutputSchema,
  handler: async (input, context) => {
    if (!isRuntimeContext(context)) {
      return createValidationError('send_gmail can only be called in a runtime context')
    }

    const resolved = resolveSend(input)
    if ('error' in resolved) return createValidationError(resolved.error)

    try {
      const { client } = await getAuthenticatedOAuthClient(context.env as GoogleInstallEnv)
      const gmail = gmailClient(client)
      const raw = toGmailRaw(
        buildMimeMessage({
          from: resolved.from,
          to: resolved.to,
          cc: resolved.cc,
          bcc: resolved.bcc,
          subject: resolved.subject,
          text: input.message.content,
          html: input.message.contentRaw ?? null,
          ...(resolved.messageId ? { messageId: resolved.messageId } : {}),
          ...(resolved.inReplyTo ? { inReplyTo: resolved.inReplyTo } : {}),
          ...(resolved.references ? { references: resolved.references } : {}),
          attachments: await fetchAttachments(input.message.attachments),
        }),
      )

      let sent
      try {
        sent = await gmail.users.messages.send({
          userId: 'me',
          requestBody: { raw, ...(resolved.threadId ? { threadId: resolved.threadId } : {}) },
        })
      } catch (error) {
        // The Gmail thread is gone (deleted): send as a new thread.
        if (!resolved.threadId || statusOf(error) !== 404) throw error
        sent = await gmail.users.messages.send({ userId: 'me', requestBody: { raw } })
      }

      const remoteId = sent.data.id
      if (!remoteId) throw new Error('Gmail did not return a message id')
      context.log('[send_gmail] Sent', {
        remoteId,
        threadId: sent.data.threadId,
        to: resolved.to.length,
        cc: resolved.cc.length,
        bcc: resolved.bcc.length,
      })
      return createSuccessResponse({
        status: 'sent' as const,
        remoteId,
        ...(sent.data.threadId ? { conversationId: sent.data.threadId } : {}),
      })
    } catch (error) {
      context.log.error('[send_gmail] Failed', {
        error: error instanceof Error ? error.message : String(error),
        messageId: input.message.id,
      })
      return googleToolFailure(error)
    }
  },
}
