/**
 * Instagram Channel
 *
 * Instagram Direct messaging via Meta Graph API.
 */

import { defineChannel } from 'skedyul'
import { META_RESOURCES } from '../../lib/channel_setup_handles'
import { metaManagement } from './management'

export default defineChannel({
  handle: 'instagram',
  label: 'Instagram',
  icon: 'Instagram',

  fields: [
    {
      handle: 'igsid',
      label: 'Instagram Scoped ID',
      identifier: true,
      definition: 'string',
      visibility: {
        data: true,
        list: true,
        filters: true,
      },
    },
  ],

  capabilities: {
    messaging: {
      label: 'Instagram',
      icon: 'Instagram',
      receive: 'receive_meta',
      send: 'send_instagram',
      // The person must message the account first; replies only within 24h.
      initiation: 'contact',
      window: { hours: 24 },
    },
  },
  // Settings → Communication (./management.ts).
  management: metaManagement({
    noun: { one: 'account', many: 'accounts' },
    order: 4,
    resource: META_RESOURCES.instagram,
    itemIcon: 'Instagram',
    listTitle: 'Instagram accounts',
    listDescription: 'Professional accounts linked to your Facebook Pages.',
    addTool: 'add_instagram_account',
    removeTool: 'remove_instagram_account',
    removeLabel: 'Remove account',
    removeBody: 'Messages stop arriving in Threads and past conversations stay. The Instagram account itself is not changed.',
    emptyTitle: 'No Instagram accounts',
    emptyDescription: 'Link an Instagram professional account to one of your Facebook Pages, then refresh this page.',
  }),
})
