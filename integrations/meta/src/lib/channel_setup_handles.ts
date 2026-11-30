/** Handles shared by the channels' `management` config and channel_setup.ts. */
export const META_CONNECTION = 'meta'
export const META_RESOURCES = {
  pages: 'facebook_page',
  instagram: 'instagram_account',
  whatsapp: 'whatsapp_number',
} as const

export type ResourceItem = {
  id: string
  title: string
  subtitle?: string | null
  status: string
  communicationChannelId?: string | null
  data?: Record<string, unknown>
}

/** Marks each asset added when a channel with its identifier exists. */
export function withAddedStatus(
  items: Array<Omit<ResourceItem, 'status' | 'communicationChannelId'> & { identifier: string }>,
  channelsByIdentifier: Map<string, string>,
): ResourceItem[] {
  return items.map(({ identifier, ...item }) => {
    const channelId = channelsByIdentifier.get(identifier)
    return {
      ...item,
      status: channelId ? 'added' : 'available',
      communicationChannelId: channelId ?? null,
    }
  })
}
