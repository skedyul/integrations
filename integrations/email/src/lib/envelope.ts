/**
 * The email envelope Skedyul sends with a message on an email thread:
 * recipients, subject and reply headers chosen by the platform (reply all
 * by default) or the composer (Subject, Cc, Bcc).
 */
import { z } from 'skedyul'

const EnvelopeAddressSchema = z.object({
  address: z.string(),
  name: z.string().optional(),
})

export const SendEnvelopeSchema = z
  .object({
    subject: z.string().optional(),
    to: z.array(EnvelopeAddressSchema).optional(),
    cc: z.array(EnvelopeAddressSchema).optional(),
    bcc: z.array(EnvelopeAddressSchema).optional(),
    conversationId: z.string().optional(),
    messageId: z.string().optional(),
    inReplyTo: z.string().optional(),
    references: z.array(z.string()).optional(),
  })
  .passthrough()

export type SendEnvelope = z.infer<typeof SendEnvelopeSchema>

export type EnvelopeSend = {
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  headers: Record<string, string>
}

/** Strip anything that could start a new header line. */
function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function isAddress(value: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)
}

function addressList(list: Array<{ address: string; name?: string }> | undefined): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list ?? []) {
    const address = headerValue(item.address)
    const key = address.toLowerCase()
    if (!isAddress(address) || seen.has(key)) continue
    seen.add(key)
    const name = item.name ? headerValue(item.name).replace(/"/g, "'") : ''
    out.push(name ? `"${name}" <${address}>` : address)
  }
  return out
}

/**
 * Who it goes to, the subject and the reply headers. Without an envelope
 * (or with an empty To) the message goes to the conversation's recipient.
 */
export function resolveEnvelopeSend(input: {
  envelope?: SendEnvelope | null
  recipient: string
  title?: string | null
}): EnvelopeSend {
  const envelope = input.envelope ?? null
  const to = addressList(envelope?.to)
  const subject =
    headerValue(envelope?.subject ?? '') || headerValue(input.title ?? '') || 'No Subject'
  const headers: Record<string, string> = {}
  if (envelope?.messageId) headers['Message-Id'] = headerValue(envelope.messageId)
  if (envelope?.inReplyTo) headers['In-Reply-To'] = headerValue(envelope.inReplyTo)
  const references = (envelope?.references ?? []).map(headerValue).filter(Boolean)
  if (references.length > 0) headers.References = references.join(' ')
  return {
    to: to.length > 0 ? to : [input.recipient],
    cc: addressList(envelope?.cc),
    bcc: addressList(envelope?.bcc),
    subject,
    headers,
  }
}

// ── Incoming mail ────────────────────────────────────────────────────────

export type EnvelopeAddress = { address: string; name?: string }

/** `envelope` on receiveMessage: who a message is between, and its reply chain. */
export type ReceiveEnvelope = {
  conversationId: string
  subject?: string
  from: EnvelopeAddress
  to: EnvelopeAddress[]
  cc: EnvelopeAddress[]
  messageId?: string
  inReplyTo?: string
  references?: string[]
  direction: 'inbound'
}

/** `<id@host>`, whatever spacing or brackets it came with. */
export function normalizeMessageId(value: string | null | undefined): string | undefined {
  const raw = (value ?? '').trim().replace(/^<+|>+$/g, '').trim()
  return raw && !/\s/.test(raw) ? `<${raw}>` : undefined
}

/** Message-IDs in a References / In-Reply-To header, oldest first. */
export function parseMessageIdList(value: string | null | undefined): string[] {
  const found = (value ?? '').match(/<[^<>\s]+>/g)
  if (found) return found.map((id) => normalizeMessageId(id)).filter((id): id is string => !!id)
  return (value ?? '')
    .split(/\s+/)
    .map((id) => normalizeMessageId(id))
    .filter((id): id is string => !!id)
}

/**
 * The conversation an email belongs to: the first message of its reply
 * chain (References, else In-Reply-To), else the email itself. A reply and
 * the email it answers end up with the same id.
 */
export function conversationIdFor(input: {
  references?: string[] | null
  inReplyTo?: string | null
  messageId?: string | null
}): string | undefined {
  return (
    normalizeMessageId(input.references?.[0]) ??
    normalizeMessageId(input.inReplyTo) ??
    normalizeMessageId(input.messageId)
  )
}

/** Split an address header on commas that are not inside quotes or brackets. */
function splitAddressHeader(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let quoted = false
  let angle = 0
  for (const ch of value) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '<') angle++
    else if (!quoted && ch === '>') angle = Math.max(0, angle - 1)
    if (ch === ',' && !quoted && angle === 0) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  parts.push(current)
  return parts.map((p) => p.trim()).filter(Boolean)
}

/** `"Ann Lee" <ann@example.com>, bob@example.com` → addresses. */
export function parseAddressHeader(value: string | null | undefined): EnvelopeAddress[] {
  const out: EnvelopeAddress[] = []
  const seen = new Set<string>()
  for (const part of splitAddressHeader(value ?? '')) {
    const bracket = part.match(/^(.*)<([^<>]+)>\s*$/)
    const address = (bracket ? bracket[2] : part).trim().toLowerCase()
    if (!isAddress(address) || seen.has(address)) continue
    seen.add(address)
    const name = bracket ? bracket[1].trim().replace(/^"|"$/g, '').trim() : ''
    out.push(name ? { address, name } : { address })
  }
  return out
}

/**
 * The envelope for an email that came in: its people and reply chain. Null
 * when the sender's address can't be read.
 */
export function toReceiveEnvelope(input: {
  from: string
  to?: string | null
  cc?: string | null
  subject?: string | null
  messageId?: string | null
  inReplyTo?: string | null
  references?: string | null
}): ReceiveEnvelope | null {
  const from = parseAddressHeader(input.from)[0]
  if (!from) return null
  const references = parseMessageIdList(input.references)
  const inReplyTo = parseMessageIdList(input.inReplyTo)[0]
  const messageId = normalizeMessageId(input.messageId)
  const conversationId = conversationIdFor({ references, inReplyTo, messageId })
  if (!conversationId) return null
  const subject = headerValue(input.subject ?? '')
  return {
    conversationId,
    ...(subject ? { subject } : {}),
    from,
    to: parseAddressHeader(input.to),
    cc: parseAddressHeader(input.cc),
    ...(messageId ? { messageId } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(references.length > 0 ? { references } : {}),
    direction: 'inbound',
  }
}
