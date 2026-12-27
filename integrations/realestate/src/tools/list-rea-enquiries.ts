/**
 * List recent REA enquiries and whether each one is in the CRM.
 *
 * Read-only. Returns no contact details, and never touches the webhook
 * subscription (that is `ensure_rea_webhooks`).
 */

import {
  z,
  type ToolDefinition,
  createSuccessResponse,
  createValidationError,
  createExternalError,
} from 'skedyul'
import { getEnquiryStatuses, isEnquiryMapped } from '../lib/enquiry-status'
import { ReaClient } from '../lib/rea-client'
import { listAgencyRecords } from '../lib/reconcile-agencies'
import type { ReaClientEnv } from '../lib/rea-types'

const DEFAULT_HOURS = 24
const MAX_HOURS = 24 * 30

const InputSchema = z.object({
  hours: z
    .number()
    .int()
    .min(1)
    .max(MAX_HOURS)
    .optional()
    .describe(`How many hours back to look. Default ${DEFAULT_HOURS}, at most ${MAX_HOURS}.`),
})

const OutputSchema = z.object({
  since: z.string(),
  missing_count: z.number().int(),
  complete: z.boolean(),
  enquiries: z.array(
    z.object({
      enquiry_id: z.string(),
      agency_id: z.string(),
      received_at: z.string().nullable(),
      enquiry_type: z.string().nullable(),
      status: z.enum(['in_crm', 'duplicate', 'missing']),
    }),
  ),
  message: z.string(),
})

type Input = z.infer<typeof InputSchema>
type Output = z.infer<typeof OutputSchema>

export const listReaEnquiriesRegistry: ToolDefinition<Input, Output> = {
  name: 'list_rea_enquiries',
  label: 'List REA enquiries',
  ui: { title: 'Checked REA enquiries', activeTitle: 'Checking REA enquiries' },
  description:
    'Read-only. List the enquiries realestate.com.au received recently and whether each one was saved to the CRM. Use it to find enquiries missed during an outage. An enquiry received in the last few minutes may still be saving.',
  inputSchema: InputSchema,
  outputSchema: OutputSchema,
  handler: async (input, context) => {
    const env = context.env as ReaClientEnv
    if (!env.REA_CLIENT_ID || !env.REA_CLIENT_SECRET) {
      return createValidationError(
        'REA partner credentials are not configured. Contact your administrator.',
      )
    }

    try {
      if (!(await isEnquiryMapped())) {
        return createValidationError(
          'Enquiries are not mapped to the CRM yet, so there is nothing to compare with. Map them in Settings → CRM → Sources.',
        )
      }

      const agencies = (await listAgencyRecords()).filter(
        (agency) => agency.status === 'ACTIVE' && agency.has_lead_scope,
      )
      if (agencies.length === 0) {
        return createValidationError('No agency is connected. Run Check Ignite status first.')
      }

      const client = ReaClient.fromEnv(env)
      const hours = input.hours ?? DEFAULT_HOURS
      const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString()
      const pages = await Promise.all(
        agencies.map((agency) => client.listEnquiries({ since, agencyId: agency.agency_id })),
      )
      const complete = pages.every((page) => page.complete)
      const found = pages
        .flatMap((page) => page.enquiries)
        .sort((left, right) => (right.receivedAt ?? '').localeCompare(left.receivedAt ?? ''))
      const statuses = await getEnquiryStatuses(found)

      const enquiries = found.map((enquiry) => ({
        enquiry_id: enquiry.id,
        agency_id: enquiry.agencyId,
        received_at: enquiry.receivedAt ?? null,
        enquiry_type: enquiry.type ?? null,
        status: statuses.get(enquiry.id) ?? ('missing' as const),
      }))
      const missing = enquiries.filter((enquiry) => enquiry.status === 'missing').length

      return createSuccessResponse({
        since,
        missing_count: missing,
        complete,
        enquiries,
        message: [
          `REA has ${enquiries.length} enquiries since ${since}. ${missing} not in the CRM.`,
          ...(complete ? [] : ['REA has more than were read. Use fewer hours.']),
          ...(missing > 0 ? ['Recover each one with recover_rea_enquiry.'] : []),
        ].join(' '),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[REA] list_rea_enquiries failed:', message)
      return createExternalError('REA', message)
    }
  },
}
