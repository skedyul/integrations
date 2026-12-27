import { describe, expect, it, jest, beforeAll, beforeEach } from '@jest/globals'

type AnyFn = (...args: any[]) => any

const list = jest.fn<AnyFn>()
const receiveMessage = jest.fn<AnyFn>()
const attachFilesToMessage = jest.fn<AnyFn>()
const exchangeRaw = jest.fn<AnyFn>()
const processAttachments = jest.fn<AnyFn>()
// Emails with a readable sender are captured with an envelope (threading).
const receiveEnvelopeMessage = jest.fn<AnyFn>()
let currentToken = 'sk_wkp_installation'

const skedyul = await import('skedyul')
jest.unstable_mockModule('skedyul', () => ({
  ...skedyul,
  communicationChannel: { list, receiveMessage, attachFilesToMessage },
  getConfig: () => ({ baseUrl: 'https://admin.example', apiToken: currentToken }),
  token: { exchangeRaw },
  runWithConfig: async (_config: unknown, fn: () => Promise<unknown>) => fn(),
}))

const inboundEmail = {
  from: 'sender@example.com',
  to: 'gym@skedyul.app',
  subject: 'Hello',
  textBody: 'Hi',
  htmlBody: '<p>Hi</p>',
  messageId: '<abc@mail.example>',
  timestamp: new Date(0),
  attachments: [] as Array<{ name: string; contentType: string; size: number; url: string }>,
}

jest.unstable_mockModule('../../lib/email_provider', () => ({
  createEmailProvider: () => ({
    name: 'mock',
    verifyWebhook: async () => true,
    parseInboundEmail: async () => inboundEmail,
  }),
}))

jest.unstable_mockModule('../../lib/attachments', () => ({ processAttachments }))
jest.unstable_mockModule('../../lib/receive_envelope', () => ({ receiveEnvelopeMessage }))

let handler: AnyFn

beforeAll(async () => {
  handler = (await import('../receive_email')).receiveEmailRegistry.handler as AnyFn
})

const context = {
  env: { MAILGUN_SIGNING_SECRET: 'secret' },
  app: { id: 'app_1', versionId: 'ver_1' },
  log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}
const request = { method: 'POST', headers: {}, body: '' }

describe('receive_email webhook', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    currentToken = 'sk_wkp_installation'
    inboundEmail.attachments = []
    list.mockReset().mockResolvedValue([{ id: 'comm_1', appInstallationId: 'inst_1' }])
    receiveMessage.mockReset()
    receiveEnvelopeMessage.mockReset().mockResolvedValue({ messageId: 'msg_1' })
    attachFilesToMessage.mockReset().mockResolvedValue({ attachmentCount: 1 })
    exchangeRaw.mockReset().mockResolvedValue({ token: 'sk_wkp_scoped' })
    processAttachments.mockReset()
  })

  it('returns 200 with the messageId when the email is captured', async () => {
    const res = await handler(request, context)
    expect(res).toEqual({ status: 200, body: { success: true, messageId: 'msg_1' } })
    expect(receiveEnvelopeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ communicationChannelId: 'comm_1', remoteId: '<abc@mail.example>' }),
    )
    expect(receiveMessage).not.toHaveBeenCalled()
  })

  it('returns 500 with the cause when receiveMessage fails (email not captured)', async () => {
    receiveEnvelopeMessage.mockRejectedValue(new Error('Channel does not belong to this app version'))
    const res = await handler(request, context)
    expect(res).toEqual({
      status: 500,
      body: {
        error: 'Failed to process email',
        stage: 'receive_message',
        detail: 'Channel does not belong to this app version',
      },
    })
  })

  it('returns 500 at the installation_scope stage when the token exchange fails', async () => {
    currentToken = 'sk_prv_provision'
    exchangeRaw.mockRejectedValue(new Error('Installation not accessible'))
    const res = await handler(request, context)
    expect(res.status).toBe(500)
    expect(res.body).toMatchObject({ stage: 'installation_scope', detail: 'Installation not accessible' })
    expect(receiveEnvelopeMessage).not.toHaveBeenCalled()
  })

  describe('after the email is captured', () => {
    beforeEach(() => {
      inboundEmail.attachments = [
        { name: 'a.pdf', contentType: 'application/pdf', size: 10, url: 'https://storage/a' },
      ]
    })

    it('links attachments and returns 200', async () => {
      processAttachments.mockResolvedValue([
        { fileId: 'file_1', name: 'a.pdf', mimeType: 'application/pdf', size: 10 },
      ])
      const res = await handler(request, context)
      expect(res).toEqual({ status: 200, body: { success: true, messageId: 'msg_1' } })
      expect(attachFilesToMessage).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'msg_1' }),
      )
    })

    it('does not return 500 when every attachment fails to upload', async () => {
      processAttachments.mockResolvedValue([])
      const res = await handler(request, context)
      expect(res.status).toBe(200)
      expect(res.body).toEqual({
        success: true,
        messageId: 'msg_1',
        attachmentError: 'Failed to process all 1 email attachment(s)',
      })
      expect(attachFilesToMessage).not.toHaveBeenCalled()
      expect(console.error).toHaveBeenCalledWith(
        '[Email Webhook] Email captured but attachments failed:',
        expect.objectContaining({ messageId: 'msg_1' }),
      )
    })

    it('does not return 500 when attachFilesToMessage throws', async () => {
      processAttachments.mockResolvedValue([
        { fileId: 'file_1', name: 'a.pdf', mimeType: 'application/pdf', size: 10 },
      ])
      attachFilesToMessage.mockRejectedValue(new Error('core unavailable'))
      const res = await handler(request, context)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({
        success: true,
        messageId: 'msg_1',
        attachmentError: 'Failed to link attachments: core unavailable',
      })
    })

    it('does not return 500 when processAttachments itself throws', async () => {
      processAttachments.mockRejectedValue(new Error('boom'))
      const res = await handler(request, context)
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ attachmentError: 'Failed to link attachments: boom' })
    })
  })
})
