/**
 * Fetch one enquiry from REA and run it through the normal enquiry sync.
 *
 * For an enquiry whose webhook failed. Replaying the webhook stops working
 * after 8 hours, when REA's signature on it expires.
 */

import {
  z,
  type ToolDefinition,
  createSuccessResponse,
  createValidationError,
  createNotFoundError,
  createExternalError,
} from 'skedyul'
import type { ReaEnquiryRecord } from '../events/types'
import { createReaEvent } from '../lib/create-rea-event'
import { getEnquiryStatuses, isEnquiryMapped } from '../lib/enquiry-status'
import { ReaClient, ReaRequestError } from '../lib/rea-client'
import { prepareEnquiryCreatedEvent } from '../lib/rea-enquiry'
import { findActiveAgencyByOwnerId } from '../lib/reconcile-agencies'
import {
  REA_LEAD_EVENT_CATEGORY,
  REA_LEAD_EVENT_TYPE,
  type ReaClientEnv,
} from '../lib/rea-types'

/** How far around the enquiry to look for REA's second copy of it. */
const DUPLICATE_MARGIN_MS = 5 * 60 * 1000

const InputSchema = z.object({
  enquiry_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .describe('REA enquiry id, from list_rea_enquiries'),
})

const OutputSchema = z.object({
  outcome: z.enum(['recovered', 'already_in_crm', 'duplicate']),
  enquiry_id: z.string(),
  agency_id: z.string(),
  received_at: z.string().nullable(),
  message: z.string(),
})

type Input = z.infer<typeof InputSchema>
type Output = z.infer<typeof OutputSchema>

const MESSAGES: Record<Output['outcome'], string> = {
  recovered:
    'Sent to the enquiry sync. It is saved to the CRM within a minute or so; check with list_rea_enquiries.',
  already_in_crm: 'This enquiry is already in the CRM. Nothing was changed.',
  duplicate:
    'REA sent this enquiry twice and the other copy is in the CRM. Nothing was changed.',
}

async function withPossibleDuplicates(
  client: ReaClient,
  enquiry: ReaEnquiryRecord,
): Promise<ReaEnquiryRecord[]> {
  const receivedAt = Date.parse(enquiry.receivedAt ?? '')
  if (Number.isNaN(receivedAt)) return [enquiry]
  const { enquiries } = await client.listEnquiries({
    since: new Date(receivedAt - DUPLICATE_MARGIN_MS).toISOString(),
    agencyId: enquiry.agencyId,
  })
  const others = enquiries.filter(
    (other) => other.id !== enquiry.id && other.receivedAt === enquiry.receivedAt,
  )
  return [enquiry, ...others]
}

export const recoverReaEnquiryRegistry: ToolDefinition<Input, Output> = {
  name: 'recover_rea_enquiry',
  label: 'Recover REA enquiry',
  ui: { title: 'Recovered REA enquiry', activeTitle: 'Recovering REA enquiry' },
  description:
    'Fetch one missed enquiry from realestate.com.au and save it to the CRM through the normal enquiry sync, which also creates or updates the customer and property. Does nothing if the enquiry is already in the CRM. Find ids with list_rea_enquiries.',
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
          'Enquiries are not mapped to the CRM yet. Map them in Settings → CRM → Sources.',
        )
      }

      const client = ReaClient.fromEnv(env)
      const enquiry = await client.fetchEnquiryById(input.enquiry_id)

      const agency = await findActiveAgencyByOwnerId(enquiry.agencyId)
      if (!agency) {
        return createValidationError(
          `Agency ${enquiry.agencyId} is not connected to this workplace.`,
        )
      }

      const respond = (outcome: Output['outcome']) =>
        createSuccessResponse({
          outcome,
          enquiry_id: enquiry.id,
          agency_id: enquiry.agencyId,
          received_at: enquiry.receivedAt ?? null,
          message: MESSAGES[outcome],
        })

      const statuses = await getEnquiryStatuses(await withPossibleDuplicates(client, enquiry))
      const status = statuses.get(enquiry.id)
      if (status === 'in_crm') return respond('already_in_crm')
      if (status === 'duplicate') return respond('duplicate')

      const { payload, correlationId } = prepareEnquiryCreatedEvent({
        webhookEvent: {
          resourceUrl: '',
          resourceId: enquiry.id,
          eventTime: enquiry.processedAt ?? enquiry.receivedAt ?? new Date().toISOString(),
          eventId: `recovered-${enquiry.id}`,
          eventType: REA_LEAD_EVENT_TYPE,
          eventCategory: REA_LEAD_EVENT_CATEGORY,
          ownerId: agency.agency_id,
          ownerType: 'agency',
          subscriptionId: env.REA_LEAD_SUBSCRIPTION_ID?.trim() || 'recovered',
        },
        agency: {
          agency_id: agency.agency_id,
          integration_id: agency.integration_id,
        },
        enquiry,
      })

      const { emitted } = await createReaEvent('enquiry.created', payload, {
        correlationId,
        trigger: 'tool_call',
      })
      if (!emitted) {
        return createValidationError(
          'Nothing in this workplace listens for new REA enquiries, so it was not saved. Turn on the enquiry sync in Settings → CRM → Sources.',
        )
      }
      return respond('recovered')
    } catch (error) {
      if (error instanceof ReaRequestError && error.status === 404) {
        return createNotFoundError('REA enquiry', input.enquiry_id)
      }
      const message = error instanceof Error ? error.message : String(error)
      console.error('[REA] recover_rea_enquiry failed:', message)
      return createExternalError('REA', message)
    }
  },
}
