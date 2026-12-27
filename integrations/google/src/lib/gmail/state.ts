/**
 * The Gmail mailbox state kept on its `gmail_push` registration, and pure
 * helpers around it (no Google client, so they load cheaply).
 */
import { timingSafeEqual } from 'node:crypto'

/** Stored as the `gmail_push` registration's context. */
export interface GmailMailboxState {
  email: string
  channel_id: string
  /** Secret on the push URL (`?token=`), so only our subscription can call it. */
  token: string
  /** Last Gmail history id we imported up to. */
  history_id?: string
  topic?: string
  subscription?: string
  /** `users.watch` expiry (ISO). */
  watch_expiration?: string
  last_synced_at?: string
}

export function parseMailboxState(context: unknown): GmailMailboxState | null {
  if (!context || typeof context !== 'object') return null
  const c = context as Record<string, unknown>
  if (typeof c.email !== 'string' || typeof c.channel_id !== 'string' || typeof c.token !== 'string') {
    return null
  }
  const str = (key: string) => (typeof c[key] === 'string' && c[key] ? (c[key] as string) : undefined)
  return {
    email: c.email,
    channel_id: c.channel_id,
    token: c.token,
    ...(str('history_id') ? { history_id: str('history_id') } : {}),
    ...(str('topic') ? { topic: str('topic') } : {}),
    ...(str('subscription') ? { subscription: str('subscription') } : {}),
    ...(str('watch_expiration') ? { watch_expiration: str('watch_expiration') } : {}),
    ...(str('last_synced_at') ? { last_synced_at: str('last_synced_at') } : {}),
  }
}

export function tokensMatch(expected: string, actual: string | null | undefined): boolean {
  if (!actual) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(actual)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function pushEndpoint(registrationUrl: string, token: string): string {
  const url = new URL(registrationUrl)
  url.searchParams.set('token', token)
  return url.toString()
}

/** Larger of two Gmail history ids (they are increasing integers as strings). */
export function laterHistoryId(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b
  if (!b) return a
  try {
    return BigInt(a) >= BigInt(b) ? a : b
  } catch {
    return b
  }
}
