/**
 * Build an RFC 2822 message for `gmail.users.messages.send`.
 */
import { randomBytes } from 'node:crypto'
import {
  encodeHeaderValue,
  formatAddress,
  formatAddressList,
  sanitizeHeader,
  type EmailAddress,
} from './address'

export interface MimeAttachment {
  filename: string
  mimeType: string
  content: Buffer
}

export interface MimeMessageInput {
  from: EmailAddress
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  text: string
  html?: string | null
  messageId?: string
  inReplyTo?: string
  references?: string[]
  attachments?: MimeAttachment[]
  date?: Date
}

const CRLF = '\r\n'

function boundary(): string {
  return `=_skedyul_${randomBytes(12).toString('hex')}`
}

function base64Lines(content: Buffer): string {
  return (content.toString('base64').match(/.{1,76}/g) ?? []).join(CRLF)
}

function textPart(body: string, subtype: 'plain' | 'html'): string {
  return [
    `Content-Type: text/${subtype}; charset="UTF-8"`,
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(body, 'utf8')),
  ].join(CRLF)
}

function filenameParam(filename: string): string {
  const clean = sanitizeHeader(filename).replace(/"/g, "'") || 'attachment'
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(clean)) return `"${clean}"`
  return `"${encodeHeaderValue(clean)}"`
}

function attachmentPart(attachment: MimeAttachment): string {
  const name = filenameParam(attachment.filename)
  return [
    `Content-Type: ${sanitizeHeader(attachment.mimeType) || 'application/octet-stream'}; name=${name}`,
    `Content-Disposition: attachment; filename=${name}`,
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(attachment.content),
  ].join(CRLF)
}

function multipart(subtype: 'mixed' | 'alternative', parts: string[]): string {
  const b = boundary()
  return [
    `Content-Type: multipart/${subtype}; boundary="${b}"`,
    '',
    ...parts.flatMap((part) => [`--${b}`, part]),
    `--${b}--`,
    '',
  ].join(CRLF)
}

/** Header lines plus body, joined with CRLF. */
export function buildMimeMessage(input: MimeMessageInput): string {
  if (input.to.length === 0 && (input.cc ?? []).length === 0 && (input.bcc ?? []).length === 0) {
    throw new Error('An email needs at least one recipient')
  }

  const headers: string[] = [
    `From: ${formatAddress(input.from)}`,
  ]
  if (input.to.length > 0) headers.push(`To: ${formatAddressList(input.to)}`)
  if (input.cc?.length) headers.push(`Cc: ${formatAddressList(input.cc)}`)
  // Gmail reads Bcc to deliver, then drops it from what recipients see.
  if (input.bcc?.length) headers.push(`Bcc: ${formatAddressList(input.bcc)}`)
  headers.push(`Subject: ${encodeHeaderValue(sanitizeHeader(input.subject))}`)
  headers.push(`Date: ${(input.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`)
  if (input.messageId) headers.push(`Message-ID: ${sanitizeHeader(input.messageId)}`)
  if (input.inReplyTo) headers.push(`In-Reply-To: ${sanitizeHeader(input.inReplyTo)}`)
  if (input.references?.length) {
    headers.push(`References: ${input.references.map(sanitizeHeader).join(' ')}`)
  }
  headers.push('MIME-Version: 1.0')

  const body =
    input.html && input.html.trim()
      ? multipart('alternative', [textPart(input.text, 'plain'), textPart(input.html, 'html')])
      : textPart(input.text, 'plain')

  const attachments = input.attachments ?? []
  const content =
    attachments.length > 0
      ? multipart('mixed', [body, ...attachments.map(attachmentPart)])
      : body

  return `${headers.join(CRLF)}${CRLF}${content}`
}

/** The `raw` field Gmail expects: base64url of the whole message. */
export function toGmailRaw(message: string): string {
  return Buffer.from(message, 'utf8').toString('base64url')
}
