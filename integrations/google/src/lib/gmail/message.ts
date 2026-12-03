/**
 * Read a Gmail API message (`format: 'full'`) into what Skedyul stores:
 * the envelope (who, subject, Message-ID chain), the text, and attachments.
 */
import {
  decodeHeaderValue,
  parseAddress,
  parseAddressList,
  parseMessageIdList,
  type EmailAddress,
} from './address'

/** The parts of `gmail_v1.Schema$MessagePart` this module reads. */
export interface GmailMessagePart {
  partId?: string | null
  mimeType?: string | null
  filename?: string | null
  headers?: Array<{ name?: string | null; value?: string | null }> | null
  body?: { attachmentId?: string | null; size?: number | null; data?: string | null } | null
  parts?: GmailMessagePart[] | null
}

export interface GmailApiMessage {
  id?: string | null
  threadId?: string | null
  labelIds?: string[] | null
  internalDate?: string | null
  historyId?: string | null
  snippet?: string | null
  payload?: GmailMessagePart | null
}

export interface GmailAttachmentRef {
  filename: string
  mimeType: string
  size: number
  /** Fetch with `users.messages.attachments.get` when set. */
  attachmentId?: string
  /** Small parts come inline (base64url). */
  data?: string
}

export interface ParsedGmailMessage {
  id: string
  threadId: string
  labelIds: string[]
  internalDate: number
  from: EmailAddress
  to: EmailAddress[]
  cc: EmailAddress[]
  bcc: EmailAddress[]
  replyTo: EmailAddress[]
  subject: string
  messageId: string | null
  inReplyTo: string | null
  references: string[]
  text: string
  html: string | null
  attachments: GmailAttachmentRef[]
  /** Sent from the mailbox itself (Gmail's SENT label). */
  isSent: boolean
  /** Auto-replies, bulk mail and bounces, by their headers. */
  isAutomated: boolean
}

export function decodeBase64Url(data: string): Buffer {
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function headerMap(part: GmailMessagePart | null | undefined): Map<string, string> {
  const map = new Map<string, string>()
  for (const h of part?.headers ?? []) {
    if (!h.name || h.value == null) continue
    const key = h.name.toLowerCase()
    // Keep the first occurrence, as mail clients do for these headers.
    if (!map.has(key)) map.set(key, h.value)
  }
  return map
}

function charsetOf(part: GmailMessagePart): string {
  const contentType = headerMap(part).get('content-type') ?? ''
  const match = contentType.match(/charset="?([^";\s]+)"?/i)
  return match?.[1]?.toLowerCase() ?? 'utf-8'
}

function decodeText(part: GmailMessagePart): string {
  const data = part.body?.data
  if (!data) return ''
  const bytes = decodeBase64Url(data)
  try {
    return new TextDecoder(charsetOf(part)).decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

function isAttachment(part: GmailMessagePart): boolean {
  if (part.filename) return true
  const disposition = headerMap(part).get('content-disposition') ?? ''
  return /^\s*attachment/i.test(disposition)
}

function walk(
  part: GmailMessagePart,
  out: { text: string[]; html: string[]; attachments: GmailAttachmentRef[] },
): void {
  const mimeType = (part.mimeType ?? '').toLowerCase()
  if (part.parts && part.parts.length > 0) {
    if (mimeType === 'multipart/alternative') {
      // One rendering of the same content: take the plain and the HTML once.
      const plain = part.parts.find((p) => p.mimeType?.toLowerCase() === 'text/plain')
      const html = part.parts.find((p) => p.mimeType?.toLowerCase() === 'text/html')
      const nested = part.parts.filter((p) => p !== plain && p !== html)
      if (plain && !isAttachment(plain)) out.text.push(decodeText(plain))
      if (html && !isAttachment(html)) out.html.push(decodeText(html))
      for (const p of nested) walk(p, out)
      return
    }
    for (const p of part.parts) walk(p, out)
    return
  }

  if (isAttachment(part) && (part.body?.attachmentId || part.body?.data)) {
    out.attachments.push({
      filename: decodeHeaderValue(part.filename || 'attachment'),
      mimeType: part.mimeType || 'application/octet-stream',
      size: part.body?.size ?? 0,
      ...(part.body?.attachmentId ? { attachmentId: part.body.attachmentId } : {}),
      ...(!part.body?.attachmentId && part.body?.data ? { data: part.body.data } : {}),
    })
    return
  }
  if (mimeType === 'text/plain') out.text.push(decodeText(part))
  else if (mimeType === 'text/html') out.html.push(decodeText(part))
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

/** Readable text from an HTML body, when a message has no text/plain part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
      if (entity.startsWith('#x') || entity.startsWith('#X')) {
        return String.fromCodePoint(parseInt(entity.slice(2), 16))
      }
      if (entity.startsWith('#')) return String.fromCodePoint(parseInt(entity.slice(1), 10))
      return ENTITIES[entity.toLowerCase()] ?? match
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Where a mail client's quoted history starts, if this line begins it. */
function startsQuote(lines: string[], i: number): boolean {
  const line = lines[i] ?? ''
  const next = lines[i + 1] ?? ''
  // Gmail, Apple Mail: "On Tue, 3 Dec 2026 at 10:00, Tom <tom@x.com> wrote:",
  // sometimes wrapped onto a second line.
  if (/^\s*On\s/.test(line)) {
    if (/wrote:\s*$/.test(line)) return true
    if (/wrote:\s*$/.test(next) && `${line} ${next}`.length < 400) return true
  }
  // Outlook
  if (/^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i.test(line)) return true
  if (/^\s*From:\s.+$/.test(line) && /^\s*(Sent|Date|To|Subject):/i.test(next)) return true
  return false
}

/**
 * The new part of a reply: drops the quoted history mail clients append,
 * so the thread shows what this message says rather than the whole chain.
 * The full body stays on the message as HTML.
 */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let cut = lines.length
  for (let i = 1; i < lines.length; i++) {
    if (startsQuote(lines, i)) {
      cut = i
      break
    }
  }
  const kept = lines.slice(0, cut)
  // Trailing "> ..." lines are quoted text without a header.
  while (kept.length > 0 && /^\s*(>.*)?$/.test(kept[kept.length - 1] ?? '')) kept.pop()
  const result = kept.join('\n').trim()
  return result || text.trim()
}

function isAutomatedMessage(headers: Map<string, string>): boolean {
  const autoSubmitted = headers.get('auto-submitted')
  if (autoSubmitted && autoSubmitted.toLowerCase() !== 'no') return true
  const precedence = headers.get('precedence')?.toLowerCase()
  if (precedence === 'bulk' || precedence === 'junk' || precedence === 'list') return true
  if (headers.has('list-unsubscribe') || headers.has('list-id')) return true
  const from = headers.get('from')?.toLowerCase() ?? ''
  return /mailer-daemon|postmaster@/.test(from)
}

export function parseGmailMessage(message: GmailApiMessage): ParsedGmailMessage | null {
  if (!message.id || !message.threadId || !message.payload) return null
  const headers = headerMap(message.payload)
  const from = parseAddress(headers.get('from') ?? '')
  if (!from) return null

  const bodies = { text: [] as string[], html: [] as string[], attachments: [] as GmailAttachmentRef[] }
  walk(message.payload, bodies)
  const html = bodies.html.filter(Boolean).join('\n') || null
  const plain = bodies.text.filter(Boolean).join('\n')
  const fullText = plain || (html ? htmlToText(html) : '') || message.snippet || ''

  const labelIds = message.labelIds ?? []
  const date = Number(message.internalDate)

  return {
    id: message.id,
    threadId: message.threadId,
    labelIds,
    internalDate: Number.isFinite(date) ? date : 0,
    from,
    to: parseAddressList(headers.get('to')),
    cc: parseAddressList(headers.get('cc')),
    bcc: parseAddressList(headers.get('bcc')),
    replyTo: parseAddressList(headers.get('reply-to')),
    subject: decodeHeaderValue(headers.get('subject') ?? '').trim(),
    messageId: parseMessageIdList(headers.get('message-id'))[0] ?? null,
    inReplyTo: parseMessageIdList(headers.get('in-reply-to'))[0] ?? null,
    references: parseMessageIdList(headers.get('references')),
    text: stripQuotedReply(fullText),
    html,
    attachments: bodies.attachments,
    isSent: labelIds.includes('SENT'),
    isAutomated: isAutomatedMessage(headers),
  }
}

/** Labels that mean a message is not part of a real conversation. */
const SKIPPED_LABELS = new Set(['DRAFT', 'SPAM', 'TRASH', 'CHAT'])

/** Whether a history entry's message should be imported into Skedyul. */
export function shouldImportLabels(labelIds: string[] | null | undefined): boolean {
  const labels = labelIds ?? []
  if (labels.some((l) => SKIPPED_LABELS.has(l))) return false
  return labels.includes('INBOX') || labels.includes('SENT')
}
