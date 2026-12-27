/**
 * A parsed Gmail message as `communicationChannel.receiveMessage` input,
 * with the email envelope the platform threads by.
 */
import type { EmailAddress } from './address'
import type { ParsedGmailMessage } from './message'

/** `envelope` on receiveMessage: who a message is between, and its reply chain. */
export interface ReceiveEnvelope {
  conversationId: string
  subject?: string
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc?: EmailAddress[]
  messageId?: string
  inReplyTo?: string
  references?: string[]
  direction: 'inbound' | 'outbound'
}

export interface ReceiveEnvelopeMessageInput {
  communicationChannelId: string
  from: string
  to: string
  message: {
    message: string
    contentRaw?: string
    title?: string
    remoteId: string
  }
  remoteId: string
  envelope: ReceiveEnvelope
  expectedAttachmentCount?: number
}

export function toReceiveEnvelope(parsed: ParsedGmailMessage): ReceiveEnvelope {
  return {
    conversationId: parsed.threadId,
    ...(parsed.subject ? { subject: parsed.subject } : {}),
    from: parsed.from,
    to: parsed.to,
    cc: parsed.cc,
    // Only our own sent copy carries Bcc; nobody else's does.
    ...(parsed.isSent && parsed.bcc.length > 0 ? { bcc: parsed.bcc } : {}),
    ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
    ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo } : {}),
    ...(parsed.references.length > 0 ? { references: parsed.references } : {}),
    direction: parsed.isSent ? 'outbound' : 'inbound',
  }
}

export function toReceiveInput(
  channel: { id: string; identifierValue: string },
  parsed: ParsedGmailMessage,
): ReceiveEnvelopeMessageInput {
  return {
    communicationChannelId: channel.id,
    from: parsed.from.address,
    to: channel.identifierValue,
    message: {
      message: parsed.text,
      ...(parsed.html ? { contentRaw: parsed.html } : {}),
      ...(parsed.subject ? { title: parsed.subject } : {}),
      remoteId: parsed.id,
    },
    remoteId: parsed.id,
    envelope: toReceiveEnvelope(parsed),
    ...(parsed.attachments.length > 0
      ? { expectedAttachmentCount: parsed.attachments.length }
      : {}),
  }
}
