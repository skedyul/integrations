import type { createTwilioClient } from './twilio_client'
import { withTwilioAuth } from './twilio_client'

/**
 * The Twilio push credential that lets Twilio wake a phone for an incoming
 * call. Made by the platform's Terraform (terraform/environments/mobile-push
 * in skedyul/app) under these names; the env vars, when set, take priority.
 */
export const PUSH_CREDENTIAL_NAMES = {
  android: 'Skedyul app (Android)',
  ios: 'Skedyul app (iOS)',
} as const

export type PushDevice = keyof typeof PUSH_CREDENTIAL_NAMES

/** The credential's SID among the account's, by its name. */
export function findPushCredentialSid(
  credentials: { sid: string; friendlyName?: string | null }[],
  device: PushDevice,
): string | null {
  return (
    credentials.find(
      (credential) => credential.friendlyName === PUSH_CREDENTIAL_NAMES[device],
    )?.sid ?? null
  )
}

const found = new Map<string, string>()

export async function getPushCredentialSid(
  client: ReturnType<typeof createTwilioClient>,
  env: Record<string, string | undefined>,
  device: PushDevice,
): Promise<string | null> {
  const configured =
    device === 'android'
      ? env.TWILIO_PUSH_CREDENTIAL_SID_ANDROID
      : env.TWILIO_PUSH_CREDENTIAL_SID_IOS
  if (configured) return configured

  const key = `${env.TWILIO_ACCOUNT_SID ?? ''}:${device}`
  const cached = found.get(key)
  if (cached) return cached

  const credentials = await withTwilioAuth(() =>
    client.chat.v2.credentials.list({ limit: 50 }),
  )
  const sid = findPushCredentialSid(credentials, device)
  if (sid) found.set(key, sid)
  return sid
}
