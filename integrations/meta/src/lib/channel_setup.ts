/**
 * Bridges the Meta app's connection and assets to Settings → Communication.
 *
 * The page shows one Meta connection shared by the WhatsApp, Messenger and
 * Instagram channel kinds, and for each kind the assets the connected
 * account can add (numbers, Pages, Instagram accounts), marked added or not.
 * `syncMetaChannelSetup` reports all of it from Meta's Graph API; the add and
 * remove tools call it after they change something. Reporting is best
 * effort: a platform without the channelSetup API must not break a tool.
 */
import { AppAuthInvalidError, channelSetup, communicationChannel, instance } from 'skedyul'
import { MetaClient } from './meta_client'
import { getMetaConnectionFromEnv } from './meta_install_env'
import { toE164Phone } from './meta_webhook/phone_identifier'

import { META_CONNECTION, META_RESOURCES, withAddedStatus } from './channel_setup_handles'

export { META_CONNECTION, META_RESOURCES, withAddedStatus }

type EnvRecord = Record<string, string | undefined>

type RequestContext = { request?: { params?: Record<string, string | undefined> } }

/**
 * The internal record behind a channel, for remove tools run from a
 * channel's tab on the Communication page (which pass the channel, not the
 * record). Matches the channel identifier to the record's identifying field.
 */
export async function instanceIdForChannel(
  model: 'facebook_page' | 'instagram_account' | 'whatsapp_phone_number',
  field: 'page_id' | 'instagram_account_id' | 'phone',
  input: { communicationChannelId?: string },
  context: RequestContext,
): Promise<string | undefined> {
  const channelId = input.communicationChannelId || context.request?.params?.communicationChannelId
  if (!channelId) return undefined
  const channel = await communicationChannel.get(channelId)
  if (!channel?.identifierValue) return undefined
  const { data } = await instance.list(model, {
    filter: { [field]: { eq: channel.identifierValue } },
    limit: 1,
  })
  return (data[0] as { id?: string } | undefined)?.id
}

async function channelIdentifiers(): Promise<Map<string, string>> {
  const channels = (await communicationChannel.list()) as Array<{ id: string; identifierValue?: string }>
  return new Map(
    channels.flatMap((c) => (c.identifierValue ? [[c.identifierValue, c.id] as [string, string]] : [])),
  )
}

/**
 * Reports the Meta connection and every asset the account can add. Never
 * throws: a failed lookup leaves that list as it was.
 */
export async function syncMetaChannelSetup(env: EnvRecord): Promise<{
  connection: 'connected' | 'not_connected' | 'expired'
  pages: number
  instagram: number
  whatsapp: number
}> {
  const result = { connection: 'not_connected' as 'connected' | 'not_connected' | 'expired', pages: 0, instagram: 0, whatsapp: 0 }
  try {
    const appId = env.META_APP_ID || process.env.META_APP_ID
    const appSecret = env.META_APP_SECRET || process.env.META_APP_SECRET
    const version = env.GRAPH_API_VERSION || process.env.GRAPH_API_VERSION
    const connection = getMetaConnectionFromEnv(env)
    const token = env.META_ACCESS_TOKEN

    if (!token || !appId || !appSecret || !version) {
      await channelSetup.setConnection({
        connection: META_CONNECTION,
        state: 'not_connected',
        note: 'Connect your Meta business account to add WhatsApp numbers, Facebook Pages and Instagram accounts.',
      })
      return result
    }

    const client = new MetaClient(appId, appSecret, version)
    const channels = await channelIdentifiers()

    // Pages first: it is also the check that the token still works.
    let pages
    try {
      pages = await client.getPages(token)
    } catch (error) {
      if (error instanceof AppAuthInvalidError) {
        await channelSetup.setConnection({
          connection: META_CONNECTION,
          state: 'expired',
          accountName: connection.business_name || null,
          note: 'Meta access has expired or was removed. Reconnect to keep messages flowing.',
        })
        result.connection = 'expired'
        return result
      }
      throw error
    }

    await channelSetup.setConnection({
      connection: META_CONNECTION,
      state: 'connected',
      accountName: connection.business_name || null,
      accountDetail: connection.waba_id ? `WhatsApp Business Account ${connection.waba_id}` : null,
      note: null,
    })
    result.connection = 'connected'

    const pageItems = withAddedStatus(
      pages.data.map((p) => ({ id: p.id, identifier: p.id, title: p.name })),
      channels,
    )
    await channelSetup.syncResources({ resource: META_RESOURCES.pages, items: pageItems, replace: true })
    result.pages = pageItems.length

    try {
      const accounts = await client.getInstagramAccounts(token)
      const igItems = withAddedStatus(
        accounts.data.map((a) => ({
          id: a.id,
          identifier: a.id,
          title: a.username ? `@${a.username}` : a.id,
          subtitle: a.name ?? null,
        })),
        channels,
      )
      await channelSetup.syncResources({ resource: META_RESOURCES.instagram, items: igItems, replace: true })
      result.instagram = igItems.length
    } catch (error) {
      console.warn('[channelSetup] Could not list Instagram accounts:', error)
    }

    if (connection.waba_id) {
      try {
        const numbers = await client.getPhoneNumbers(connection.waba_id, token)
        const waItems = withAddedStatus(
          numbers.data.map((n) => ({
            id: n.id,
            identifier: toE164Phone(n.display_phone_number),
            title: n.display_phone_number,
            subtitle: n.verified_name ?? null,
            data: { quality: n.quality_rating ?? '' },
          })),
          channels,
        )
        await channelSetup.syncResources({ resource: META_RESOURCES.whatsapp, items: waItems, replace: true })
        result.whatsapp = waItems.length
      } catch (error) {
        console.warn('[channelSetup] Could not list WhatsApp numbers:', error)
      }
    }
  } catch (error) {
    console.warn('[channelSetup] Could not sync Meta setup:', error)
  }
  return result
}
