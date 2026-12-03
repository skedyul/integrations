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
