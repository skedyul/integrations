/**
 * Messenger Channel
 *
 * Facebook Messenger messaging via Meta Graph API.
 */

import { defineChannel } from 'skedyul'
import { META_RESOURCES } from '../../lib/channel_setup_handles'
import { metaManagement } from './management'

export default defineChannel({
  handle: 'messenger',
  label: 'Messenger',
  icon: 'MessageCircle',

  fields: [
    {
      handle: 'psid',
      label: 'Messenger PSID',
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
      label: 'Messenger',
      icon: 'MessageCircle',
      receive: 'receive_meta',
      send: 'send_messenger',
      // The person must message the Page first; replies only within 24h.
      initiation: 'contact',
      window: { hours: 24 },
    },
  },
  // Settings → Communication (./management.ts).
  management: metaManagement({
    noun: { one: 'Page', many: 'Pages' },
    order: 3,
    resource: META_RESOURCES.pages,
    itemIcon: 'MessageCircle',
    listTitle: 'Facebook Pages',
    listDescription: 'Pages you manage. Messages to an added Page arrive in Threads.',
    addTool: 'add_facebook_page',
    removeTool: 'remove_facebook_page',
    removeLabel: 'Remove Page',
    removeBody: 'Messages stop arriving in Threads and past conversations stay. The Page itself is not changed.',
    emptyTitle: 'No Facebook Pages',
    emptyDescription: 'Pages you manage appear here once Meta is connected.',
  }),
})
