/**
 * WhatsApp Channel
 *
 * WhatsApp messaging via Meta Graph API.
 */

import { defineChannel } from 'skedyul'
import { META_RESOURCES } from '../../lib/channel_setup_handles'
import { metaManagement } from './management'

export default defineChannel({
  handle: 'whatsapp',
  label: 'WhatsApp',
  icon: 'MessageSquare',

  fields: [
    {
      handle: 'phone',
      label: 'Phone',
      identifier: true,
      definition: 'phone',
      visibility: {
        data: true,
        list: true,
        filters: true,
      },
    },
  ],

  capabilities: {
    messaging: {
      label: 'WhatsApp',
      icon: 'MessageSquare',
      receive: 'receive_meta',
      send: 'send_whatsapp',
      // Free-form messages only within 24h of the customer's last message.
      // Outside it the platform sends an approved template it creates here.
      window: { hours: 24 },
      templates: {
        create: 'create_whatsapp_template',
        delete: 'delete_whatsapp_template',
      },
    },
  },
  // Settings → Communication (./management.ts).
  management: metaManagement({
    noun: { one: 'number', many: 'numbers' },
    order: 2,
    resource: META_RESOURCES.whatsapp,
    itemIcon: 'MessageSquare',
    listTitle: 'WhatsApp numbers',
    listDescription: 'Numbers on your WhatsApp Business Account.',
    addTool: 'add_whatsapp_number',
    removeTool: 'remove_whatsapp_number',
    removeLabel: 'Remove number',
    removeBody: 'Messages stop arriving in Threads and past conversations stay. The number stays on your WhatsApp Business Account.',
    emptyTitle: 'No WhatsApp numbers',
    emptyDescription: 'Add a number to your WhatsApp Business Account in WhatsApp Manager, then refresh this page.',
    columns: [{ key: 'quality', label: 'Quality' }],
  }),
})
