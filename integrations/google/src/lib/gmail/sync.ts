/**
 * Import new Gmail messages since the stored history id: list the mailbox
 * history, fetch each new message, and hand them to Skedyul oldest first
 * (so a reply finds the message it answers).
 */
import type { gmail_v1 } from 'googleapis'
import { laterHistoryId, type GmailMailboxState } from './state'
import {
  decodeBase64Url,
  parseGmailMessage,
  shouldImportLabels,
  type GmailAttachmentRef,
  type ParsedGmailMessage,
} from './message'
import { toReceiveInput } from './envelope'
import { attachGmailFiles, receiveEnvelopeMessage } from './receive'

/** Gmail inbox tabs that hold newsletters and notifications, not conversations. */
const BULK_CATEGORIES = new Set([
  'CATEGORY_PROMOTIONS',
  'CATEGORY_SOCIAL',
  'CATEGORY_UPDATES',
  'CATEGORY_FORUMS',
])

/** How far back to look when the stored history id is too old to use. */
const RESYNC_QUERY = 'newer_than:2d (in:inbox OR in:sent)'
const RESYNC_LIMIT = 50
/** Upper bound per run; the rest waits for the next run. */
const MAX_MESSAGES_PER_RUN = 200

export interface SyncResult {
  historyId: string | undefined
  imported: number
  duplicates: number
  skipped: number
  failed: number
  resynced: boolean
  /** More history is waiting than one run imports. */
  truncated: boolean
}

type Log = {
  info: (message: string, ...args: unknown[]) => void
  warn: (message: string, ...args: unknown[]) => void
}

function statusOf(error: unknown): number | undefined {
  const e = error as { code?: unknown; status?: unknown; response?: { status?: unknown } }
  const status = e?.response?.status ?? e?.status ?? e?.code
  return typeof status === 'number' ? status : undefined
}

/** Whether to import a parsed message as part of a conversation. */
export function isConversationMessage(parsed: ParsedGmailMessage): boolean {
  if (parsed.isSent) return true
  if (parsed.isAutomated) return false
  return !parsed.labelIds.some((l) => BULK_CATEGORIES.has(l))
}

async function listHistoryMessageIds(
  gmail: gmail_v1.Gmail,
  startHistoryId: string,
): Promise<{ ids: string[]; historyId: string | undefined; truncated: boolean }> {
  const ids: string[] = []
  const seen = new Set<string>()
  let historyId: string | undefined
  let pageToken: string | undefined
  let truncated = false
  do {
    const { data } = await gmail.users.history.list({
      userId: 'me',
      startHistoryId,
      historyTypes: ['messageAdded'],
      maxResults: 500,
      ...(pageToken ? { pageToken } : {}),
    })
    for (const entry of data.history ?? []) {
      for (const added of entry.messagesAdded ?? []) {
        const id = added.message?.id
        if (!id || seen.has(id) || !shouldImportLabels(added.message?.labelIds)) continue
        if (ids.length >= MAX_MESSAGES_PER_RUN) {
          truncated = true
          break
        }
        seen.add(id)
        ids.push(id)
      }
      if (truncated) {
        // Resume from the last fully read entry next time.
        historyId = entry.id ? String(BigInt(entry.id) - 1n) : historyId
        break
      }
    }
    if (!truncated && data.historyId) historyId = laterHistoryId(historyId, String(data.historyId))
    pageToken = truncated ? undefined : data.nextPageToken ?? undefined
  } while (pageToken)
  return { ids, historyId, truncated }
}

async function recentMessageIds(gmail: gmail_v1.Gmail): Promise<string[]> {
  const { data } = await gmail.users.messages.list({
    userId: 'me',
    q: RESYNC_QUERY,
    maxResults: RESYNC_LIMIT,
  })
  return (data.messages ?? []).flatMap((m) => (m.id ? [m.id] : []))
}

export async function fetchParsedMessages(
  gmail: gmail_v1.Gmail,
  ids: string[],
  log: Log,
): Promise<{ messages: ParsedGmailMessage[]; failed: number }> {
  const messages: ParsedGmailMessage[] = []
  let failed = 0
  for (const id of ids) {
    try {
      const { data } = await gmail.users.messages.get({ userId: 'me', id, format: 'full' })
      const parsed = parseGmailMessage(data)
      if (parsed) messages.push(parsed)
    } catch (error) {
      const status = statusOf(error)
      // Deleted since it was added: nothing to import.
      if (status === 404) continue
      // Rate limits and outages: stop without moving the history id, so the
      // next run (or the push retry) picks these messages up again.
      if (status === 429 || (status !== undefined && status >= 500)) throw error
      failed++
      log.warn(`[Gmail] Could not fetch message ${id}:`, error)
    }
  }
  messages.sort((a, b) => a.internalDate - b.internalDate)
  return { messages, failed }
}

/**
 * Import everything new in the mailbox since `state.history_id`. Returns the
 * history id to store next. Throws on auth errors (the platform refreshes
 * the token and retries); other per-message failures are counted and logged.
 */
export async function syncGmailMailbox(input: {
  gmail: gmail_v1.Gmail
  state: GmailMailboxState
  channel: { id: string; identifierValue: string }
  log: Log
}): Promise<SyncResult> {
  const { gmail, state, log } = input
  const result: SyncResult = {
    historyId: state.history_id,
    imported: 0,
    duplicates: 0,
    skipped: 0,
    failed: 0,
    resynced: false,
    truncated: false,
  }

  let ids: string[]
  if (!state.history_id) {
    const profile = (await gmail.users.getProfile({ userId: 'me' })).data
    result.historyId = profile.historyId ? String(profile.historyId) : undefined
    return result
  }
  try {
    const listed = await listHistoryMessageIds(gmail, state.history_id)
    ids = listed.ids
    result.historyId = laterHistoryId(state.history_id, listed.historyId)
    result.truncated = listed.truncated
  } catch (error) {
    // The history id is too old (Gmail keeps about a week): start over
    // from now, importing the last couple of days so recent mail is there.
    if (statusOf(error) !== 404) throw error
    log.warn('[Gmail] History id expired; resyncing recent mail')
    const profile = (await gmail.users.getProfile({ userId: 'me' })).data
    ids = await recentMessageIds(gmail)
    result.historyId = profile.historyId ? String(profile.historyId) : undefined
    result.resynced = true
  }

  if (ids.length === 0) return result

  const { messages, failed } = await fetchParsedMessages(gmail, ids, log)
  result.failed += failed

  const fetchAttachment = async (ref: GmailAttachmentRef, messageId: string) => {
    const { data } = await gmail.users.messages.attachments.get({
      userId: 'me',
      messageId,
      id: ref.attachmentId!,
    })
    return decodeBase64Url(data.data ?? '')
  }

  for (const parsed of messages) {
    if (!isConversationMessage(parsed)) {
      result.skipped++
      continue
    }
    try {
      const received = await receiveEnvelopeMessage(toReceiveInput(input.channel, parsed))
      if (received.duplicate) {
        result.duplicates++
        continue
      }
      result.imported++
      if (parsed.attachments.length > 0 && received.messageId) {
        try {
          await attachGmailFiles(received.messageId, parsed.attachments, (ref) =>
            fetchAttachment(ref, parsed.id),
          )
        } catch (error) {
          log.warn(`[Gmail] Attachments for ${parsed.id} not imported:`, error)
        }
      }
    } catch (error) {
      result.failed++
      log.warn(`[Gmail] Could not import message ${parsed.id}:`, error)
    }
  }

  log.info('[Gmail] Sync finished', {
    email: state.email,
    imported: result.imported,
    duplicates: result.duplicates,
    skipped: result.skipped,
    failed: result.failed,
    resynced: result.resynced,
  })
  return result
}
