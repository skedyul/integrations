/**
 * Hand a Gmail message to Skedyul: `communicationChannel.receiveMessage`
 * with the email envelope, then its attachments.
 */
import { communicationChannel, file, getConfig } from 'skedyul'
import type { ReceiveEnvelopeMessageInput } from './envelope'
import { decodeBase64Url, type GmailAttachmentRef } from './message'

export {
  toReceiveEnvelope,
  toReceiveInput,
  type ReceiveEnvelope,
  type ReceiveEnvelopeMessageInput,
} from './envelope'

/**
 * `communicationChannel.receiveMessage` with `envelope`. The SDK's client
 * does not forward `envelope` yet, so this posts the same Core API call
 * itself. Switch to the SDK call once it passes `envelope` through.
 */
export async function receiveEnvelopeMessage(
  input: ReceiveEnvelopeMessageInput,
): Promise<{ messageId: string; duplicate: boolean }> {
  const { baseUrl, apiToken } = getConfig()
  if (!baseUrl || !apiToken) {
    throw new Error('Skedyul client not configured: missing SKEDYUL_API_URL or token')
  }
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/core`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiToken}` },
    body: JSON.stringify({ method: 'communicationChannel.receiveMessage', params: input }),
  })
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    const text = await response.text()
    throw new Error(`Core API returned non-JSON response (${response.status}): ${text.slice(0, 100)}`)
  }
  const payload = (await response.json()) as {
    success?: boolean
    data?: { messageId?: string; duplicate?: boolean }
    errors?: Array<{ field?: string; message: string }>
  }
  if (!payload.success || !response.ok) {
    const message =
      payload.errors?.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message)).join('; ') ||
      `Core API error (${response.status})`
    throw new Error(message)
  }
  return {
    messageId: payload.data?.messageId ?? '',
    duplicate: payload.data?.duplicate === true,
  }
}

export type FetchAttachment = (ref: GmailAttachmentRef) => Promise<Buffer>

/** Upload a message's attachments and link them to the Skedyul message. */
export async function attachGmailFiles(
  messageId: string,
  attachments: GmailAttachmentRef[],
  fetchAttachment: FetchAttachment,
): Promise<number> {
  if (attachments.length === 0) return 0
  const uploaded: Array<{ fileId: string; name: string; mimeType: string; size: number }> = []
  for (const ref of attachments) {
    try {
      const content = ref.data ? decodeBase64Url(ref.data) : await fetchAttachment(ref)
      const result = await file.upload({
        content,
        name: ref.filename,
        mimeType: ref.mimeType,
        path: 'attachments',
      })
      uploaded.push({
        fileId: result.id,
        name: ref.filename,
        mimeType: ref.mimeType,
        size: content.length,
      })
    } catch (error) {
      console.warn(`[Gmail] Attachment ${ref.filename} not imported:`, error)
    }
  }
  if (uploaded.length === 0) {
    throw new Error(`Failed to import all ${attachments.length} attachment(s)`)
  }
  await communicationChannel.attachFilesToMessage({ messageId, attachments: uploaded })
  return uploaded.length
}
