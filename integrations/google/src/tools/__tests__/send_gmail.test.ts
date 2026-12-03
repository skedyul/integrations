import { describe, expect, it } from '@jest/globals'
import { gmailThreadIdFor, resolveSend, subjectFromBody, type SendGmailInput } from '../send_gmail'

const input = (overrides: Partial<SendGmailInput> = {}): SendGmailInput =>
  ({
    channel: { id: 'ch', handle: 'gmail', identifierValue: 'me@shop.com' },
    message: { id: 'msg', content: 'Thursday at 10 works.\nThanks' },
    ...overrides,
  }) as SendGmailInput

describe('resolveSend', () => {
  it('uses the envelope on email threads', () => {
    const resolved = resolveSend(
      input({
        envelope: {
          conversationId: '18c2f0a1b2',
          subject: 'Re: Booking',
          from: { address: 'me@shop.com' },
          to: [{ address: 'jane@x.com' }],
          cc: [{ address: 'tom@x.com' }],
          bcc: [],
          messageId: '<m@shop.com>',
          inReplyTo: '<a@x.com>',
          references: ['<a@x.com>'],
        },
      }),
    )
    expect(resolved).toEqual({
      from: { address: 'me@shop.com' },
      to: [{ address: 'jane@x.com' }],
      cc: [{ address: 'tom@x.com' }],
      bcc: [],
      subject: 'Re: Booking',
      messageId: '<m@shop.com>',
      inReplyTo: '<a@x.com>',
      references: ['<a@x.com>'],
      threadId: '18c2f0a1b2',
    })
  })

  it('falls back to the 1:1 recipient with a subject from the body', () => {
    expect(
      resolveSend(input({ recipient: { address: 'jane@x.com' }, contact: { id: 'c', name: 'Jane' } } as Partial<SendGmailInput>)),
    ).toMatchObject({
      to: [{ address: 'jane@x.com', name: 'Jane' }],
      subject: 'Thursday at 10 works.',
    })
  })

  it('needs an email recipient', () => {
    expect(resolveSend(input({ recipient: { address: '+61400000000' } } as Partial<SendGmailInput>))).toEqual({
      error: expect.stringContaining('recipient'),
    })
  })
})

describe('helpers', () => {
  it('only passes real Gmail thread ids', () => {
    expect(gmailThreadIdFor({ conversationId: 'pending:thr_1' } as never)).toBeUndefined()
    expect(gmailThreadIdFor({ conversationId: '18c2f0' } as never)).toBe('18c2f0')
  })

  it('shortens long first lines', () => {
    expect(subjectFromBody('')).toBe('(no subject)')
    expect(subjectFromBody('x'.repeat(100))).toHaveLength(78)
  })
})
