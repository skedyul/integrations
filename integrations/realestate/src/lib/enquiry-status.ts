import { instance } from 'skedyul'
import type { ReaEnquiryRecord } from '../events/types'
import { enquiryCreatedCorrelationId, transformReaEnquiryRecord } from './rea-enquiry'

const LOOKUP_CHUNK = 50

/**
 * - `in_crm`: this app saved it
 * - `duplicate`: REA's second copy of an enquiry that is in the CRM
 * - `missing`: neither
 */
export type EnquiryStatus = 'in_crm' | 'duplicate' | 'missing'

/** Without a CRM map every lookup is empty, which would read as "all missing". */
export async function isEnquiryMapped(): Promise<boolean> {
  return instance.isConfigured('enquiry')
}

async function findSavedEnquiryIds(ids: string[]): Promise<Set<string>> {
  const saved = new Set<string>()
  for (let start = 0; start < ids.length; start += LOOKUP_CHUNK) {
    const chunk = ids.slice(start, start + LOOKUP_CHUNK)
    const { data } = await instance.list('enquiry', {
      filter: { rea_enquiry_id: { in: chunk } },
      limit: LOOKUP_CHUNK,
    })
    // Rows are keyed by the workplace's field names, which the map may rename.
    const values = new Set(data.flatMap((row) => Object.values(row)))
    for (const id of chunk) {
      if (values.has(id)) saved.add(id)
    }
  }
  return saved
}

/** REA can send one enquiry twice under two ids. Both share this fingerprint. */
function fingerprint(enquiry: ReaEnquiryRecord): string | undefined {
  return enquiryCreatedCorrelationId(transformReaEnquiryRecord(enquiry))
}

export async function getEnquiryStatuses(
  enquiries: ReaEnquiryRecord[],
): Promise<Map<string, EnquiryStatus>> {
  const saved = await findSavedEnquiryIds(enquiries.map((enquiry) => enquiry.id))
  const savedFingerprints = new Set(
    enquiries.filter((enquiry) => saved.has(enquiry.id)).map(fingerprint),
  )

  return new Map(
    enquiries.map((enquiry): [string, EnquiryStatus] => {
      if (saved.has(enquiry.id)) return [enquiry.id, 'in_crm']
      const print = fingerprint(enquiry)
      return [
        enquiry.id,
        print && savedFingerprints.has(print) ? 'duplicate' : 'missing',
      ]
    }),
  )
}
