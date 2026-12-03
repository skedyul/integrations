import { describe, expect, it } from '@jest/globals'
import { buildMimeMessage, toGmailRaw } from '../mime'

function bodyOf(message: string, type: string): string {
  const idx = message.indexOf(`Content-Type: ${type}`)
  const start = message.indexOf('\r\n\r\n', idx) + 4
  const end = message.indexOf('\r\n--', start)
  return Buffer.from(message.slice(start, end === -1 ? undefined : end).replace(/\r\n/g, ''), 'base64').toString('utf8')
}

describe('buildMimeMessage', () => {
  const base = {
    from: { address: 'me@shop.com' },
    to: [{ address: 'jane@x.com', name: 'Jane' }],
    subject: 'Booking',
    text: 'Hi Jane',
    date: new Date('2026-12-03T00:00:00Z'),
  }

  it('writes the envelope and reply headers', () => {
    const message = buildMimeMessage({
      ...base,
      cc: [{ address: 'tom@x.com' }],
      bcc: [{ address: 'boss@shop.com' }],
      subject: 'Re: Booking',
      messageId: '<m1@shop.com>',
      inReplyTo: '<a@x.com>',
      references: ['<root@x.com>', '<a@x.com>'],
    })
    const headers = message.split('\r\n\r\n')[0]!
    expect(headers).toContain('From: me@shop.com')
    expect(headers).toContain('To: Jane <jane@x.com>')
    expect(headers).toContain('Cc: tom@x.com')
    expect(headers).toContain('Bcc: boss@shop.com')
    expect(headers).toContain('Subject: Re: Booking')
    expect(headers).toContain('Message-ID: <m1@shop.com>')
    expect(headers).toContain('In-Reply-To: <a@x.com>')
    expect(headers).toContain('References: <root@x.com> <a@x.com>')
    expect(bodyOf(message, 'text/plain')).toBe('Hi Jane')
  })

  it('sends text and HTML as alternatives, with attachments', () => {
    const message = buildMimeMessage({
      ...base,
      html: '<p>Hi Jane</p>',
      attachments: [{ filename: 'invoice.pdf', mimeType: 'application/pdf', content: Buffer.from('PDF') }],
    })
    expect(message).toContain('multipart/mixed')
    expect(message).toContain('multipart/alternative')
    expect(bodyOf(message, 'text/html')).toBe('<p>Hi Jane</p>')
    expect(message).toContain('Content-Disposition: attachment; filename="invoice.pdf"')
  })

  it('does not let a subject inject headers', () => {
    const message = buildMimeMessage({ ...base, subject: 'Hi\r\nBcc: evil@x.com' })
    expect(message).not.toMatch(/\r\nBcc: evil/)
  })

  it('needs a recipient', () => {
    expect(() => buildMimeMessage({ ...base, to: [] })).toThrow('recipient')
  })

  it('encodes raw as base64url', () => {
    expect(toGmailRaw('a?b>c')).not.toMatch(/[+/=]/)
  })
})
