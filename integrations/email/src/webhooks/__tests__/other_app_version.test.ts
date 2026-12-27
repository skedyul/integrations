import { describe, expect, it, jest, beforeAll, beforeEach } from '@jest/globals'

type AnyFn = (...args: any[]) => any

const exchangeRaw = jest.fn<AnyFn>()
const receiveEnvelopeMessage = jest.fn<AnyFn>()
const jwt = (prefix: string, avi: string) =>
  `${prefix}h.${Buffer.from(JSON.stringify({ avi })).toString('base64url')}.s`
let ownToken = ''

const skedyul = await import('skedyul')
jest.unstable_mockModule('skedyul', () => ({
  ...skedyul,
  communicationChannel: {
    list: async () => [{ id: 'comm_1', appInstallationId: 'inst_1' }],
    receiveMessage: receiveEnvelopeMessage,
  },
  getConfig: () => ({ baseUrl: 'https://admin.example', apiToken: ownToken }),
  token: { exchangeRaw },
  runWithConfig: async (_config: unknown, fn: () => Promise<unknown>) => fn(),
}))
jest.unstable_mockModule('../../lib/attachments', () => ({ processAttachments: jest.fn() }))
jest.unstable_mockModule('../../lib/receive_envelope', () => ({ receiveEnvelopeMessage }))
jest.unstable_mockModule('../../lib/email_provider', () => ({
  createEmailProvider: () => ({
    verifyWebhook: async () => true,
    parseInboundEmail: async () => ({
      from: 'sender@example.com',
      to: 'gym@example.com',
      subject: 'Hello',
      textBody: 'Hi',
      messageId: '<abc@mail.example>',
      attachments: [],
    }),
  }),
}))

let handler: AnyFn
beforeAll(async () => {
  handler = (await import('../receive_email')).receiveEmailRegistry.handler as AnyFn
})

const receive = () =>
  handler({ method: 'POST', headers: {}, body: '' }, { env: { MAILGUN_SIGNING_SECRET: 's' } })

describe('receive_email when Dev and Prod both get the email', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    exchangeRaw.mockReset().mockResolvedValue({ token: jwt('sk_wkp_', 'prod') })
    receiveEnvelopeMessage.mockReset().mockResolvedValue({ messageId: 'msg_1' })
  })

  it('saves it on the version the channel is installed on', async () => {
    ownToken = jwt('sk_prv_', 'prod')
    await expect(receive()).resolves.toEqual({
      status: 200,
      body: { success: true, messageId: 'msg_1' },
    })
    expect(receiveEnvelopeMessage).toHaveBeenCalledTimes(1)
  })

  it('ignores it on the other version, without an error or a second copy', async () => {
    ownToken = jwt('sk_prv_', 'dev')
    await expect(receive()).resolves.toEqual({
      status: 200,
      body: { success: true, ignored: 'other_app_version' },
    })
    expect(receiveEnvelopeMessage).not.toHaveBeenCalled()
  })

  it('still reports a real failure to save', async () => {
    ownToken = jwt('sk_prv_', 'prod')
    receiveEnvelopeMessage.mockRejectedValue(new Error('unavailable'))
    await expect(receive()).resolves.toMatchObject({ status: 500 })
  })
})
