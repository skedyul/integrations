import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const channelGet = jest.fn<(id: string) => Promise<unknown>>()
const findMailboxRegistration = jest.fn<(email?: string) => Promise<unknown>>()
const saveMailboxState = jest.fn(async (..._args: unknown[]) => undefined)
const startGmailWatch = jest.fn(async (..._args: unknown[]) => ({ expiration: '2026-12-10T00:00:00.000Z' }))
const syncGmailMailbox = jest.fn(async (..._args: unknown[]) => ({
  historyId: '200', imported: 1, duplicates: 0, skipped: 0, failed: 0, resynced: false, truncated: false,
}))

jest.unstable_mockModule('skedyul', async () => {
  const actual = await jest.requireActual<typeof import('skedyul')>('skedyul')
  return {
    ...actual,
    communicationChannel: { ...actual.communicationChannel, get: channelGet },
    isRuntimeWebhookContext: () => true,
  }
})
jest.unstable_mockModule('../../lib/google_client.ts', () => ({
  getAuthenticatedOAuthClient: jest.fn(async () => ({ client: {}, tokens: {} })),
}))
jest.unstable_mockModule('../../lib/gmail/sync.ts', () => ({ syncGmailMailbox }))
jest.unstable_mockModule('../../lib/gmail/mailbox.ts', async () => {
  const state = await import('../../lib/gmail/state')
  return { ...state, findMailboxRegistration, saveMailboxState, startGmailWatch, gmailClient: () => ({}) }
})

const { gmailPushRegistry } = await import('../gmail_push')

const state = { email: 'me@shop.com', channel_id: 'ch_1', token: 'secret', mode: 'push', history_id: '100', topic: 'projects/p/topics/gmail-1' }
const log = Object.assign(() => undefined, { info: () => undefined, warn: () => undefined, error: () => undefined })
const context = (registration: unknown = state) => ({ env: {}, registration, appInstallationId: 'inst', workplace: { id: 'w', subdomain: 's' }, log }) as any
const request = (token: string | undefined, data: unknown) => ({
  method: 'POST', url: '', path: '', headers: {},
  query: token ? { token } : {},
  body: { message: { data: Buffer.from(JSON.stringify(data)).toString('base64') } },
}) as any

beforeEach(() => {
  jest.clearAllMocks()
  channelGet.mockResolvedValue({ id: 'ch_1', identifierValue: 'me@shop.com' })
  findMailboxRegistration.mockResolvedValue({ id: 'whkr_1', url: 'https://x/w', state: { ...state, history_id: '150' } })
})

describe('gmail_push', () => {
  it('rejects a wrong token', async () => {
    const res = await gmailPushRegistry.handler(request('nope', { emailAddress: 'me@shop.com', historyId: 1 }), context())
    expect(res.status).toBe(403)
    expect(syncGmailMailbox).not.toHaveBeenCalled()
  })

  it('syncs from the stored history id and saves the new one', async () => {
    const res = await gmailPushRegistry.handler(request('secret', { emailAddress: 'Me@Shop.com', historyId: 160 }), context())
    expect(res.status).toBe(200)
    expect((syncGmailMailbox.mock.calls[0]![0] as any).state.history_id).toBe('150')
    expect(saveMailboxState).toHaveBeenCalledWith('whkr_1', expect.objectContaining({ history_id: '200' }))
  })

  it('ignores another mailbox and a removed channel', async () => {
    expect((await gmailPushRegistry.handler(request('secret', { emailAddress: 'x@y.com', historyId: 1 }), context())).body).toMatchObject({ reason: 'other_mailbox' })
    channelGet.mockResolvedValue(null)
    expect((await gmailPushRegistry.handler(request('secret', { emailAddress: 'me@shop.com', historyId: 1 }), context())).body).toMatchObject({ reason: 'channel_removed' })
    expect(syncGmailMailbox).not.toHaveBeenCalled()
  })

  it('renews the watch, or gives up the registration', async () => {
    const renew = gmailPushRegistry.renew!
    const base = { app: {}, appInstallationId: 'inst', workplace: {}, log, env: {} } as any
    expect(await renew({ ...base, registration: { id: 'w', name: 'gmail_push', url: '', expiresAt: null, context: state } }))
      .toEqual({ expiresAt: '2026-12-10T00:00:00.000Z', context: expect.objectContaining({ watch_expiration: '2026-12-10T00:00:00.000Z' }) })
    channelGet.mockResolvedValue(null)
    expect(await renew({ ...base, registration: { id: 'w', name: 'gmail_push', url: '', expiresAt: null, context: state } })).toEqual({ delete: true })
    expect(await renew({ ...base, registration: { id: 'w', name: 'gmail_push', url: '', expiresAt: null, context: null } })).toEqual({ delete: true })
  })
})
