/**
 * Email addresses and header text (RFC 5322 / RFC 2047), without a MIME
 * library: just enough to read Gmail headers and write outgoing ones.
 */

export interface EmailAddress {
  address: string
  name?: string
}

export function normalizeEmail(address: string): string {
  return address.trim().toLowerCase()
}

function decodeQ(text: string): Buffer {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '_') {
      bytes.push(0x20)
    } else if (ch === '=' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff)
    }
  }
  return Buffer.from(bytes)
}

function decodeCharset(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

/** Decode RFC 2047 encoded words (`=?UTF-8?B?...?=`) in a header value. */
export function decodeHeaderValue(value: string): string {
  // Whitespace between two encoded words is not part of the text.
  const joined = value.replace(/(\?=)\s+(=\?)/g, '$1$2')
  return joined.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_match, charset: string, encoding: string, text: string) => {
      const bytes =
        encoding.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : decodeQ(text)
      return decodeCharset(bytes, charset.split('*')[0] ?? 'utf-8')
    },
  )
}

/** Encode a header value as an RFC 2047 word when it is not plain ASCII. */
export function encodeHeaderValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(value)) return value
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

/** Split an address list on commas that are outside quotes and angle brackets. */
function splitAddressList(value: string): string[] {
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  let inAngle = false
  let depth = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\' && inQuotes) {
      current += ch + (value[i + 1] ?? '')
      i++
      continue
    }
    if (ch === '"' && depth === 0) inQuotes = !inQuotes
    else if (!inQuotes && ch === '<') inAngle = true
    else if (!inQuotes && ch === '>') inAngle = false
    else if (!inQuotes && ch === '(') depth++
    else if (!inQuotes && ch === ')' && depth > 0) depth--
    if ((ch === ',' || ch === ';') && !inQuotes && !inAngle && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current)
  return parts.map((p) => p.trim()).filter(Boolean)
}

function unquote(name: string): string {
  const trimmed = name.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1')
  }
  return trimmed
}

const ADDRESS_RE = /[^\s<>()",;:]+@[^\s<>()",;:]+/

/** Parse one mailbox, e.g. `"Tom H" <tom@x.com>` or `tom@x.com (Tom)`. */
export function parseAddress(value: string): EmailAddress | null {
  const text = decodeHeaderValue(value).trim()
  if (!text) return null
  const angle = text.match(/^(.*)<([^<>]+)>\s*$/)
  if (angle) {
    const address = angle[2]?.trim() ?? ''
    if (!ADDRESS_RE.test(address)) return null
    const name = unquote(angle[1] ?? '')
    return name ? { address: normalizeEmail(address), name } : { address: normalizeEmail(address) }
  }
  const comment = text.match(/^([^\s()]+)\s*\(([^)]*)\)\s*$/)
  if (comment && ADDRESS_RE.test(comment[1] ?? '')) {
    const name = comment[2]?.trim()
    return name
      ? { address: normalizeEmail(comment[1]!), name }
      : { address: normalizeEmail(comment[1]!) }
  }
  const bare = text.match(ADDRESS_RE)
  return bare ? { address: normalizeEmail(bare[0]) } : null
}

/**
 * Parse an address list header. Group syntax (`Team: a@x.com, b@x.com;`)
 * yields its members; an empty group (`undisclosed-recipients:;`) yields none.
 */
export function parseAddressList(value: string | null | undefined): EmailAddress[] {
  if (!value) return []
  const withoutGroups = value.replace(/(^|,)\s*[^,:<>"@]+:\s*/g, '$1')
  const seen = new Set<string>()
  const out: EmailAddress[] = []
  for (const part of splitAddressList(withoutGroups)) {
    const parsed = parseAddress(part)
    if (!parsed || seen.has(parsed.address)) continue
    seen.add(parsed.address)
    out.push(parsed)
  }
  return out
}

function quoteName(name: string): string {
  const encoded = encodeHeaderValue(name)
  if (encoded !== name) return encoded
  return /[()<>[\]:;@\\,."]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name
}

export function formatAddress(entry: EmailAddress): string {
  const address = entry.address.trim()
  const name = entry.name?.trim()
  return name ? `${quoteName(name)} <${address}>` : address
}

export function formatAddressList(entries: EmailAddress[]): string {
  return entries.map(formatAddress).join(', ')
}

/** Message-ID references: `<a@x> <b@y>` → `['<a@x>', '<b@y>']`. */
export function parseMessageIdList(value: string | null | undefined): string[] {
  if (!value) return []
  return value.match(/<[^<>\s]+>/g) ?? []
}

/** Strip CR/LF so a value cannot inject extra headers. */
export function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}
