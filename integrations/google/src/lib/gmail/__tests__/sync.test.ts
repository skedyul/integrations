import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const receiveEnvelopeMessage = jest.fn<(input: any) => Promise<{ messageId: string; duplicate: boolean }>>()
const attachGmailFiles = jest.fn(async (..._args: unknown[]) => 1)

jest.unstable_mockModule('../receive.ts', () => ({ receiveEnvelopeMessage, attachGmailFiles }))

const { syncGmailMailbox } = await import('../sync')

const b64 = (s: string) => Buffer.from(s).toString('base64url')
const log = { info: () => undefined, warn: () => undefined }
const channel = { id: 'ch_1', identifierValue: 'me@shop.com' }
const state = { email: 'me@shop.com', channel_id: 'ch_1', token: 't', mode: 'push' as const, history_id: '100' }

function gmailMessage(id: string, date: number, opts: { from?: string; labels?: string[]; headers?: Record<string, string>; attachment?: boolean } = {}) {
  return {
    id,
    threadId: 'thr',
    labelIds: opts.labels ?? ['INBOX'],
    internalDate: String(date),
    payload: {
      mimeType: 'multipart/mixed',
      headers: Object.entries({ From: opts.from ?? 'jane@x.com', To: 'me@shop.com', Subject: 'Hi', ...opts.headers }).map(([name, value]) => ({ name, value })),
      parts: [
        { mimeType: 'text/plain', body: { data: b64(`body ${id}`) } },
        ...(opts.attachment ? [{ mimeType: 'image/png', filename: 'a.png', body: { attachmentId: 'att', size: 3 } }] : []),
      ],
    },
  }
}

function fakeGmail(messages: Record<string, any>, history: { error?: number; added?: Array<{ id: string; labels: string[] }>; historyId?: string } = {}) {
  const fail = (code: number) => Object.assign(new Error(`HTTP ${code}`), { code })
  return {
    users: {
      getProfile: jest.fn(async () => ({ data: { historyId: '500', emailAddress: 'me@shop.com' } })),
      history: {
        list: jest.fn(async () => {
          if (history.error) throw fail(history.error)
          return {
            data: {
              historyId: history.historyId ?? '200',
              history: (history.added ?? []).map((a, i) => ({
                id: String(101 + i),
                messagesAdded: [{ message: { id: a.id, labelIds: a.labels } }],
              })),
            },
          }
        }),
      },
      messages: {
        list: jest.fn(async () => ({ data: { messages: Object.keys(messages).map((id) => ({ id })) } })),
        get: jest.fn(async ({ id }: { id: string }) => {
          if (!messages[id]) throw fail(404)
          return { data: messages[id] }
        }),
        attachments: { get: jest.fn(async () => ({ data: { data: b64('png') } })) },
      },
    },
  } as any
}

beforeEach(() => {
  receiveEnvelopeMessage.mockReset()
  receiveEnvelopeMessage.mockImplementation(async (input) => ({ messageId: `tm_${input.remoteId}`, duplicate: false }))
  attachGmailFiles.mockClear()
})

describe('syncGmailMailbox', () => {
  it('imports new mail oldest first with its envelope, then attachments', async () => {
    const gmail = fakeGmail(
      {
        b: gmailMessage('b', 2000, { headers: { 'In-Reply-To': '<a@x>' } }),
        a: gmailMessage('a', 1000, { attachment: true }),
      },
      { added: [{ id: 'b', labels: ['INBOX'] }, { id: 'a', labels: ['INBOX'] }, { id: 'd', labels: ['DRAFT'] }] },
    )
    const result = await syncGmailMailbox({ gmail, state, channel, log })

    expect(receiveEnvelopeMessage.mock.calls.map((c) => c[0].remoteId)).toEqual(['a', 'b'])
    expect(receiveEnvelopeMessage.mock.calls[0]![0]).toMatchObject({
      communicationChannelId: 'ch_1',
      from: 'jane@x.com',
      envelope: { conversationId: 'thr', direction: 'inbound', to: [{ address: 'me@shop.com' }] },
      expectedAttachmentCount: 1,
    })
    expect(receiveEnvelopeMessage.mock.calls[1]![0].envelope.inReplyTo).toBe('<a@x>')
    expect(attachGmailFiles).toHaveBeenCalledTimes(1)
    expect(gmail.users.messages.get).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ historyId: '200', imported: 2, skipped: 0, failed: 0 })
  })

  it('sends our own sent mail as outbound and skips newsletters', async () => {
    const gmail = fakeGmail(
      {
        s: gmailMessage('s', 1, { from: 'me@shop.com', labels: ['SENT'] }),
        n: gmailMessage('n', 2, { headers: { 'List-Unsubscribe': '<mailto:u@x>' } }),
        p: gmailMessage('p', 3, { labels: ['INBOX', 'CATEGORY_PROMOTIONS'] }),
      },
      { added: [{ id: 's', labels: ['SENT'] }, { id: 'n', labels: ['INBOX'] }, { id: 'p', labels: ['INBOX'] }] },
    )
    const result = await syncGmailMailbox({ gmail, state, channel, log })
    expect(receiveEnvelopeMessage).toHaveBeenCalledTimes(1)
    expect(receiveEnvelopeMessage.mock.calls[0]![0].envelope.direction).toBe('outbound')
    expect(result.skipped).toBe(2)
  })

  it('counts duplicates without attaching again', async () => {
    receiveEnvelopeMessage.mockResolvedValue({ messageId: 'tm', duplicate: true })
    const gmail = fakeGmail({ a: gmailMessage('a', 1, { attachment: true }) }, { added: [{ id: 'a', labels: ['INBOX'] }] })
    const result = await syncGmailMailbox({ gmail, state, channel, log })
    expect(result.duplicates).toBe(1)
    expect(attachGmailFiles).not.toHaveBeenCalled()
  })

  it('resyncs recent mail when the history id has expired', async () => {
    const gmail = fakeGmail({ a: gmailMessage('a', 1) }, { error: 404 })
    const result = await syncGmailMailbox({ gmail, state, channel, log })
    expect(gmail.users.messages.list).toHaveBeenCalled()
    expect(result).toMatchObject({ resynced: true, historyId: '500', imported: 1 })
  })

  it('stops on rate limits so nothing is skipped', async () => {
    const gmail = fakeGmail({}, { added: [{ id: 'a', labels: ['INBOX'] }] })
    gmail.users.messages.get.mockRejectedValue(Object.assign(new Error('429'), { code: 429 }))
    await expect(syncGmailMailbox({ gmail, state, channel, log })).rejects.toThrow('429')
    expect(receiveEnvelopeMessage).not.toHaveBeenCalled()
  })

  it('starts from now when there is no history id yet', async () => {
    const gmail = fakeGmail({})
    const result = await syncGmailMailbox({ gmail, state: { ...state, history_id: undefined }, channel, log })
    expect(result.historyId).toBe('500')
    expect(gmail.users.history.list).not.toHaveBeenCalled()
  })
})
