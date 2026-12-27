import {
  conversationIdFor,
  parseAddressHeader,
  resolveEnvelopeSend,
  toReceiveEnvelope,
} from '../envelope'

describe('resolveEnvelopeSend', () => {
  it('sends to the conversation recipient with the message title when there is no envelope', () => {
    expect(
      resolveEnvelopeSend({ recipient: 'ann@example.com', title: 'Booking' }),
    ).toEqual({
      to: ['ann@example.com'],
      cc: [],
      bcc: [],
      subject: 'Booking',
      headers: {},
    })
  })

  it('uses the composer subject, Cc and Bcc', () => {
    const out = resolveEnvelopeSend({
      recipient: 'ann@example.com',
      title: 'Ignored',
      envelope: {
        subject: 'Vaccination reminder',
        to: [{ address: 'ann@example.com', name: 'Ann Lee' }],
        cc: [{ address: 'vet@clinic.com' }, { address: 'VET@clinic.com' }],
        bcc: [{ address: 'records@clinic.com' }],
      },
    })
    expect(out.to).toEqual(['"Ann Lee" <ann@example.com>'])
    expect(out.cc).toEqual(['vet@clinic.com'])
    expect(out.bcc).toEqual(['records@clinic.com'])
    expect(out.subject).toBe('Vaccination reminder')
  })

  it('sets the threading headers and keeps header injection out', () => {
    const out = resolveEnvelopeSend({
      recipient: 'ann@example.com',
      envelope: {
        subject: 'Hi\r\nBcc: evil@example.com',
        messageId: '<m2@clinic.com>',
        inReplyTo: '<m1@example.com>',
        references: ['<m0@example.com>', '<m1@example.com>'],
        cc: [{ address: 'not an address' }],
      },
    })
    expect(out.subject).toBe('Hi Bcc: evil@example.com')
    expect(out.cc).toEqual([])
    expect(out.headers).toEqual({
      'Message-Id': '<m2@clinic.com>',
      'In-Reply-To': '<m1@example.com>',
      References: '<m0@example.com> <m1@example.com>',
    })
    expect(out.to).toEqual(['ann@example.com'])
  })
})

describe('conversationIdFor', () => {
  it('is the first reference, else In-Reply-To, else the message itself', () => {
    expect(
      conversationIdFor({ references: ['<root@a>', '<mid@a>'], inReplyTo: '<mid@a>', messageId: '<me@a>' }),
    ).toBe('<root@a>')
    expect(conversationIdFor({ inReplyTo: 'mid@a', messageId: '<me@a>' })).toBe('<mid@a>')
    expect(conversationIdFor({ messageId: ' <me@a> ' })).toBe('<me@a>')
    expect(conversationIdFor({})).toBeUndefined()
  })
})

describe('parseAddressHeader', () => {
  it('reads names, bare addresses and commas inside quotes', () => {
    expect(
      parseAddressHeader('"Lee, Ann" <Ann@Example.com>, bob@example.com, not-an-address, bob@example.com'),
    ).toEqual([{ address: 'ann@example.com', name: 'Lee, Ann' }, { address: 'bob@example.com' }])
  })
})

describe('toReceiveEnvelope', () => {
  it('threads a reply with the email it answers', () => {
    const first = toReceiveEnvelope({
      from: 'Dani <dani@example.com>',
      to: 'hello@acme.skedyul.app',
      cc: 'Alex <alex@example.com>',
      subject: 'Invoice',
      messageId: '<root@example.com>',
    })
    const reply = toReceiveEnvelope({
      from: 'alex@example.com',
      to: 'dani@example.com, hello@acme.skedyul.app',
      subject: 'Re: Invoice',
      messageId: '<reply@example.com>',
      inReplyTo: '<root@example.com>',
      references: '<root@example.com>',
    })
    expect(first).toEqual({
      conversationId: '<root@example.com>',
      subject: 'Invoice',
      from: { address: 'dani@example.com', name: 'Dani' },
      to: [{ address: 'hello@acme.skedyul.app' }],
      cc: [{ address: 'alex@example.com', name: 'Alex' }],
      messageId: '<root@example.com>',
      direction: 'inbound',
    })
    expect(reply?.conversationId).toBe(first?.conversationId)
    expect(reply?.references).toEqual(['<root@example.com>'])
  })

  it('needs a sender address', () => {
    expect(toReceiveEnvelope({ from: 'nobody', messageId: '<x@y>' })).toBeNull()
  })
})
