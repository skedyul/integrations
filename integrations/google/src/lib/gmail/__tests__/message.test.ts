import { describe, expect, it } from '@jest/globals'
import {
  htmlToText,
  parseGmailMessage,
  shouldImportLabels,
  stripQuotedReply,
  type GmailApiMessage,
} from '../message'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')

function message(overrides: Partial<GmailApiMessage> = {}, headers: Record<string, string> = {}): GmailApiMessage {
  return {
    id: 'm1',
    threadId: 't1',
    labelIds: ['INBOX', 'UNREAD'],
    internalDate: '1764720000000',
    payload: {
      mimeType: 'multipart/mixed',
      headers: Object.entries({
        From: 'Jane Cooper <jane@x.com>',
        To: 'me@shop.com',
        Cc: 'Tom <tom@x.com>',
        Subject: 'Re: Booking',
        'Message-ID': '<b@x.com>',
        'In-Reply-To': '<a@shop.com>',
        References: '<root@shop.com> <a@shop.com>',
        ...headers,
      }).map(([name, value]) => ({ name, value })),
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: b64('Thursday works.\n\nOn Tue, 2 Dec 2026, Me <me@shop.com> wrote:\n> Does Thursday work?') } },
            { mimeType: 'text/html', body: { data: b64('<p>Thursday works.</p>') } },
          ],
        },
        { mimeType: 'application/pdf', filename: 'form.pdf', body: { attachmentId: 'att1', size: 10 } },
      ],
    },
    ...overrides,
  }
}

describe('parseGmailMessage', () => {
  it('reads the envelope, body and attachments', () => {
    const parsed = parseGmailMessage(message())!
    expect(parsed).toMatchObject({
      id: 'm1',
      threadId: 't1',
      from: { address: 'jane@x.com', name: 'Jane Cooper' },
      to: [{ address: 'me@shop.com' }],
      cc: [{ address: 'tom@x.com', name: 'Tom' }],
      subject: 'Re: Booking',
      messageId: '<b@x.com>',
      inReplyTo: '<a@shop.com>',
      references: ['<root@shop.com>', '<a@shop.com>'],
      text: 'Thursday works.',
      html: '<p>Thursday works.</p>',
      isSent: false,
      isAutomated: false,
    })
    expect(parsed.attachments).toEqual([
      { filename: 'form.pdf', mimeType: 'application/pdf', size: 10, attachmentId: 'att1' },
    ])
  })

  it('marks sent and automated mail', () => {
    expect(parseGmailMessage(message({ labelIds: ['SENT'] }))!.isSent).toBe(true)
    expect(parseGmailMessage(message({}, { 'List-Unsubscribe': '<mailto:x>' }))!.isAutomated).toBe(true)
    expect(parseGmailMessage(message({}, { 'Auto-Submitted': 'auto-replied' }))!.isAutomated).toBe(true)
  })

  it('falls back to HTML text when there is no plain part', () => {
    const parsed = parseGmailMessage({
      id: 'm2',
      threadId: 't2',
      payload: {
        mimeType: 'text/html',
        headers: [{ name: 'From', value: 'a@x.com' }],
        body: { data: b64('<div>Hi&nbsp;there<br>Bye</div><blockquote>old</blockquote>') },
      },
    })!
    expect(parsed.text).toBe('Hi there\nBye')
  })

  it('skips messages without a sender', () => {
    expect(parseGmailMessage(message({}, { From: '' }))).toBeNull()
  })
})

describe('stripQuotedReply', () => {
  it('cuts Gmail and Outlook quote headers', () => {
    expect(stripQuotedReply('Yes!\n\nOn Mon, Jane <j@x.com>\nwrote:\n> hi')).toBe('Yes!')
    expect(stripQuotedReply('Sure\n-----Original Message-----\nFrom: x')).toBe('Sure')
    expect(stripQuotedReply('Sure\n\nFrom: Jane\nSent: Monday\nold')).toBe('Sure')
  })

  it('keeps a message that is only a quote, and inline From: lines', () => {
    expect(stripQuotedReply('> only quoted')).toBe('> only quoted')
    expect(stripQuotedReply('Hi\nFrom: the team\nThanks')).toBe('Hi\nFrom: the team\nThanks')
  })

  it('drops trailing quoted lines', () => {
    expect(stripQuotedReply('Ok\n> earlier\n> text')).toBe('Ok')
  })
})

describe('helpers', () => {
  it('htmlToText decodes entities', () => {
    expect(htmlToText('<p>A &amp; B &#233;</p>')).toBe('A & B é')
  })

  it('imports inbox and sent mail only', () => {
    expect(shouldImportLabels(['INBOX'])).toBe(true)
    expect(shouldImportLabels(['SENT'])).toBe(true)
    expect(shouldImportLabels(['DRAFT'])).toBe(false)
    expect(shouldImportLabels(['INBOX', 'SPAM'])).toBe(false)
    expect(shouldImportLabels(['CATEGORY_PROMOTIONS'])).toBe(false)
  })
})
