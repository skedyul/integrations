/**
 * `communicationChannel.receiveMessage` with the email `envelope`. The SDK's
 * client does not forward `envelope` yet, so this posts the same Core API
 * call itself (as the Google app does). Switch to the SDK call once it
 * passes `envelope` through.
 */
import { getConfig } from 'skedyul'
import type { ReceiveEnvelope } from './envelope'

export type ReceiveEnvelopeMessageInput = {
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
