/**
 * Settings → Communication for the Meta channels.
 *
 * WhatsApp, Messenger and Instagram share one Meta connection. Each kind
 * lists the assets the connected account can add (numbers, Pages, Instagram
 * accounts), with an Add action on the ones not added yet, and a tab on each
 * channel to remove it. `sync_channel_setup` reports the connection and
 * assets when the page opens (src/lib/channel_setup.ts).
 */
import type { ChannelDefinition } from 'skedyul'
import { META_CONNECTION } from '../../lib/channel_setup_handles'

type ChannelManagementDefinition = NonNullable<ChannelDefinition['management']>
type ChannelSectionDefinition = NonNullable<ChannelManagementDefinition['setup']>['sections'][number]

const connectionSection: ChannelSectionDefinition = {
  kind: 'connection',
  handle: 'meta_connection',
  title: 'Meta business account',
  description: 'WhatsApp, Messenger and Instagram all use this connection.',
  icon: 'Link',
  connection: META_CONNECTION,
  emptyNote: 'Connect your Meta business account to add WhatsApp numbers, Facebook Pages and Instagram accounts.',
  connect: { handle: 'connect', label: 'Connect Meta', variant: 'default', href: '/settings/apps/meta' },
  reconnectLabel: 'Reconnect',
}

const statuses = {
  added: { label: 'Added', tone: 'success' as const },
  available: { label: 'Not added', tone: 'neutral' as const },
}

export function metaManagement(options: {
  noun: { one: string; many: string }
  order: number
  resource: string
  itemIcon: string
  listTitle: string
  listDescription: string
  addTool: string
  removeTool: string
  removeLabel: string
  removeBody: string
  emptyTitle: string
  emptyDescription: string
  columns?: Array<{ key: string; label: string }>
}): ChannelManagementDefinition {
  return {
    noun: options.noun,
    order: options.order,
    sync: { tool: 'sync_channel_setup' },
    setup: {
      sections: [
        connectionSection,
        {
          kind: 'resources',
          handle: options.resource,
          title: options.listTitle,
          description: options.listDescription,
          icon: options.itemIcon,
          resource: options.resource,
          noun: options.noun.one,
          itemIcon: options.itemIcon,
          columns: options.columns,
          statuses,
          actions: [
            {
              handle: 'add',
              label: 'Add',
              icon: 'Plus',
              variant: 'outline',
              tool: options.addTool,
              when: { status: ['available'] },
            },
          ],
          empty: { title: options.emptyTitle, description: options.emptyDescription },
        },
      ],
    },
    tabs: [
      {
        handle: 'remove',
        label: 'Settings',
        icon: 'Settings',
        sections: [
          {
            kind: 'details',
            handle: 'channel',
            title: 'Channel',
            icon: options.itemIcon,
            items: [],
            action: {
              handle: 'remove',
              label: options.removeLabel,
              icon: 'Trash2',
              variant: 'destructive',
              tool: options.removeTool,
              confirm: { title: `${options.removeLabel}?`, body: options.removeBody, confirmLabel: options.removeLabel },
            },
          },
        ],
      },
    ],
  }
}
