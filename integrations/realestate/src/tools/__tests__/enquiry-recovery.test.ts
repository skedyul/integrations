import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import * as actual from 'skedyul'
import { resetReaClientTokenCache } from '../../lib/rea-client'

type Row = Record<string, unknown>
const instanceList =
  jest.fn<(model: string, args: { filter?: Record<string, unknown> }) => Promise<{ data: Row[] }>>()
const isConfigured = jest.fn<(model: string) => Promise<boolean>>()
const eventCreate =
  jest.fn<(name: string, payload: Row, options: Row) => Promise<{ emitted: boolean }>>()

jest.unstable_mockModule('skedyul', () => ({
  ...actual,
  instance: { list: instanceList, isConfigured },
  event: { create: eventCreate },
}))

const { listReaEnquiriesRegistry } = await import('../list-rea-enquiries')
const { recoverReaEnquiryRegistry } = await import('../recover-rea-enquiry')

type Result<Output> = {
  success: boolean
  output?: Output | null
  error?: { code: string } | null
}
type ListOutput = {
  missing_count: number
  complete: boolean
  message: string
  enquiries: Array<{ enquiry_id: string; status: string }>
}

const list = async (input: { hours?: number }) =>
  (await listReaEnquiriesRegistry.handler(input, context)) as Result<ListOutput>
const recover = async (enquiryId: string) =>
  (await recoverReaEnquiryRegistry.handler(
    { enquiry_id: enquiryId },
    context,
  )) as Result<{ outcome: string }>

const context = { env: { REA_CLIENT_ID: 'id', REA_CLIENT_SECRET: 'secret' } } as never

const agency = {
  id: 'ins_agency',
  agency_id: 'ABCDEF',
  integration_id: 'int-1',
  has_lead_scope: true,
  status: 'ACTIVE',
}

function enquiry(id: string, receivedAt: string, phone: string) {
  return {
    id,
    agencyId: 'ABCDEF',
    receivedAt,
    type: 'REALESTATE_COM_AU_LISTING',
    comments: 'Is it still available?',
    contactDetails: { fullName: 'Test Person', email: 'person@example.com', phone },
    listing: { id: '100', address: '1 Test Street' },
  }
}

const saved = enquiry('saved-1', '2026-01-02T08:00:00.000Z', '0400000001')
const twin = { ...saved, id: 'twin-1' }
const missed = enquiry('missed-1', '2026-01-02T06:52:00.000Z', '0400000002')

const requests: Array<{ method: string; url: string }> = []
let pages: Array<Record<string, unknown>>
/** Rows in the CRM. The workplace has renamed the REA id field. */
let crmRows: Row[]

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

beforeEach(() => {
  resetReaClientTokenCache()
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  requests.length = 0
  pages = [{ _embedded: { enquiry: [missed, twin, saved] } }]
  crmRows = [{ id: 'ins_1', portal_ref: 'saved-1' }]
  isConfigured.mockResolvedValue(true)
  eventCreate.mockResolvedValue({ emitted: true })
  instanceList.mockImplementation(async (model, args) => {
    if (model === 'agency') return { data: [agency] }
    const wanted = (args.filter?.rea_enquiry_id as { in: string[] }).in
    return { data: crmRows.filter((row) => wanted.includes(String(row.portal_ref))) }
  })
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    requests.push({ method: init?.method ?? 'GET', url })
    if (url.includes('/oauth/token')) return json({ access_token: 't', expires_in: 3600 })
    if (url.includes('/lead/v1/enquiries?')) return json(pages.shift() ?? {})
    const found = [missed, twin, saved].find((item) => url.endsWith(`/enquiries/${item.id}`))
    return found ? json(found) : json({ message: 'no' }, 404)
  })
})

afterEach(() => {
  // Neither tool may read or change the webhook subscription.
  expect(requests.filter((request) => request.url.includes('/webhooks/'))).toEqual([])
  jest.restoreAllMocks()
})

describe('list_rea_enquiries', () => {
  it('says which enquiries are missing, without contact details', async () => {
    const result = await list({})

    expect(result.output?.enquiries.map((row) => [row.enquiry_id, row.status])).toEqual([
      ['twin-1', 'duplicate'],
      ['saved-1', 'in_crm'],
      ['missed-1', 'missing'],
    ])
    expect(result.output?.missing_count).toBe(1)
    expect(result.output?.complete).toBe(true)
    expect(JSON.stringify(result)).not.toMatch(/Test Person|example\.com|0400000/)
    expect(eventCreate).not.toHaveBeenCalled()
  })

  it('reads every page', async () => {
    pages = [
      { _embedded: { enquiry: [saved] }, _links: { next: { cursor: 'c2' } } },
      { _embedded: { enquiry: [missed] } },
    ]
    const result = await list({ hours: 48 })

    expect(result.output?.enquiries).toHaveLength(2)
    expect(requests.at(-1)?.url).toContain('nextPage=c2')
  })

  it.each([
    ['a next page it cannot ask for', { next: { href: 'https://example.com/2' } }, 1],
    ['a next page that repeats', { next: { cursor: 'same' } }, 2],
  ])('does not call the list complete on %s', async (_name, links, reads) => {
    const page = { _embedded: { enquiry: [saved] }, _links: links }
    pages = [page, page, page]
    const result = await list({})

    expect(result.output?.complete).toBe(false)
    expect(result.output?.message).toContain('REA has more')
    expect(requests.filter((request) => request.url.includes('since='))).toHaveLength(reads)
  })

  it('refuses when enquiries are not mapped, instead of calling them all missing', async () => {
    isConfigured.mockResolvedValue(false)
    const result = await list({})

    expect(result.success).toBe(false)
    expect(requests).toEqual([])
  })
})

describe('recover_rea_enquiry', () => {
  it('sends a missed enquiry through the same event as the webhook', async () => {
    const result = await recover('missed-1')

    expect(result.output?.outcome).toBe('recovered')
    expect(JSON.stringify(result)).not.toMatch(/Test Person|example\.com|0400000/)
    expect(eventCreate).toHaveBeenCalledTimes(1)
    const [name, payload, options] = eventCreate.mock.calls[0]
    expect(name).toBe('enquiry.created')
    expect(payload.enquiry).toMatchObject({
      rea_enquiry_id: 'missed-1',
      first_name: 'Test',
      last_name: 'Person',
      phone: '0400000002',
      listing_id: '100',
      received_at: missed.receivedAt,
    })
    expect(options).toMatchObject({ app: 'realestate', trigger: 'tool_call' })
    expect(String(options.correlationId)).toMatch(/^enquiry:/)
  })

  it.each([
    ['saved-1', 'already_in_crm'],
    ['twin-1', 'duplicate'],
  ])('changes nothing for %s (%s)', async (id, outcome) => {
    const result = await recover(id)

    expect(result.output?.outcome).toBe(outcome)
    expect(eventCreate).not.toHaveBeenCalled()
  })

  it('fails when no workflow listens for the event', async () => {
    eventCreate.mockResolvedValue({ emitted: false })
    const result = await recover('missed-1')
    expect(result.success).toBe(false)
  })

  it('fails for an agency this workplace has not connected', async () => {
    instanceList.mockResolvedValue({ data: [] })
    const result = await recover('missed-1')
    expect(result.success).toBe(false)
    expect(eventCreate).not.toHaveBeenCalled()
  })

  it('reports an unknown id as not found', async () => {
    const result = await recover('nope')
    expect(result.error?.code).toBe('NOT_FOUND')
  })
})
