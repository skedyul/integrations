import { describe, expect, it } from '@jest/globals'
import { mailboxResourceIds, parsePushNotification, readPubSubConfig } from '../pubsub'

const push = (data: unknown) => ({
  message: { data: Buffer.from(JSON.stringify(data)).toString('base64'), messageId: '1' },
  subscription: 'projects/p/subscriptions/s',
})

describe('parsePushNotification', () => {
  it('reads the Gmail payload from a Pub/Sub push, as JSON or text', () => {
    expect(parsePushNotification(push({ emailAddress: 'me@shop.com', historyId: 123 }))).toEqual({
      emailAddress: 'me@shop.com',
      historyId: '123',
    })
    expect(
      parsePushNotification(JSON.stringify(push({ emailAddress: 'me@shop.com', historyId: '9' }))),
    ).toEqual({ emailAddress: 'me@shop.com', historyId: '9' })
  })

  it('rejects anything else', () => {
    expect(parsePushNotification('nope')).toBeNull()
    expect(parsePushNotification({ message: {} })).toBeNull()
    expect(parsePushNotification(push({ historyId: 1 }))).toBeNull()
  })
})

describe('Pub/Sub config', () => {
  it('needs a project and a service account key', () => {
    expect(readPubSubConfig({})).toBeNull()
    expect(readPubSubConfig({ GMAIL_PUBSUB_PROJECT_ID: 'p', GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON: '{}' })).toBeNull()
    expect(
      readPubSubConfig({
        GMAIL_PUBSUB_PROJECT_ID: 'p',
        GMAIL_PUBSUB_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'a@p.iam', private_key: 'k' }),
      })?.projectId,
    ).toBe('p')
  })

  it('names resources per mailbox without the address in them', () => {
    const ids = mailboxResourceIds('p', 'inst_1', 'Me@Shop.com')
    expect(ids.topic).toMatch(/^projects\/p\/topics\/gmail-[0-9a-f]{24}$/)
    expect(ids.subscription.endsWith(ids.topic.split('/').pop()!)).toBe(true)
    expect(ids).toEqual(mailboxResourceIds('p', 'inst_1', 'me@shop.com'))
    expect(ids.topic).not.toContain('shop')
  })
})
