import { resolveEnvelopeSend } from '../envelope'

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
