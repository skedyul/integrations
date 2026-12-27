/**
 * Gmail channel: the connected Google account's mailbox, in Threads.
 *
 * One channel per installation (the account's own address). Mail arrives
 * through `gmail_push` (Pub/Sub push), and goes out
 * through `send_gmail`. Messages carry an email envelope (to, cc, subject,
 * Message-ID chain), so the platform threads them like email: 1:1 mail
 * joins the contact's conversation, group mail gets its own thread.
 */
import { defineChannel } from 'skedyul'

export default defineChannel({
  handle: 'gmail',
  label: 'Gmail',
  icon: 'Mail',

  fields: [
    {
      handle: 'email',
      label: 'Email',
      identifier: true,
      definition: 'email',
      visibility: {
        data: true,
        list: true,
        filters: true,
      },
    },
  ],

  capabilities: {
    messaging: {
      label: 'Gmail',
      icon: 'Mail',
      receive: 'gmail_push',
      send: 'send_gmail',
    },
  },

  // Settings → Communication: the Google connection, and connecting Gmail.
  management: {
    noun: { one: 'mailbox', many: 'mailboxes' },
    order: 5,
    sync: { tool: 'sync_gmail_setup' },
    archiveNote: 'Archiving stops showing new mail in Threads. Disconnect Gmail to stop importing it.',
    setup: {
      sections: [
        {
          kind: 'connection',
          handle: 'google_connection',
          title: 'Google account',
          description: 'Gmail uses the Google account this app is connected to.',
          icon: 'Link',
          connection: 'google',
          permissions: [
            {
              key: 'gmail',
              description: 'Read, send and watch mail in this mailbox',
              requiredFor: 'Gmail in Threads',
            },
          ],
          emptyNote: 'Connect your Google account to use its Gmail mailbox in Threads.',
          connect: {
            handle: 'connect',
            label: 'Connect Gmail',
            icon: 'Mail',
            variant: 'default',
            tool: 'connect_gmail',
          },
          reconnectLabel: 'Reconnect Gmail',
          disconnect: {
            handle: 'disconnect',
            label: 'Disconnect Gmail',
            variant: 'outline',
            tool: 'disconnect_gmail',
            confirm: {
              title: 'Disconnect Gmail?',
              body: 'New mail stops arriving in Threads. Past conversations stay, and your Google Calendar connection is not affected.',
              confirmLabel: 'Disconnect',
            },
          },
        },
        {
          kind: 'details',
          handle: 'gmail_delivery',
          title: 'Delivery',
          icon: 'Inbox',
          source: { connection: 'google' },
          items: [
            { label: 'Mailbox', key: 'email' },
            {
              label: 'New mail',
              key: 'delivery',
              badgeKey: 'delivery',
              badges: {
                push: { label: 'Instant (push)', tone: 'success' },
                stopped: { label: 'Stopped', tone: 'warning' },
              },
            },
            { label: 'Last checked', key: 'last_synced_at' },
          ],
        },
      ],
    },
  },
})
