import type {
  NormalizedReaWebhookEvent,
  ReaAgencyContext,
  ReaEnquiryRecord,
  ReaEnquiryEntity,
  ReaEnquiryEventPayload,
  ReaSplitEnquiryEntities,
} from '../events/types'
import { parseReaEventPayload } from '../events/schemas'

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function splitFullName(fullName: string | undefined): {
  first_name: string | null
  last_name: string | null
} {
  const trimmed = fullName?.trim()
  if (!trimmed) {
    return { first_name: null, last_name: null }
  }

  const spaceIndex = trimmed.indexOf(' ')
  if (spaceIndex === -1) {
    return { first_name: trimmed, last_name: null }
  }

  return {
    first_name: trimmed.slice(0, spaceIndex),
    last_name: trimmed.slice(spaceIndex + 1).trim() || null,
  }
}

export function normalizeReaWebhookEvents(
  body: Record<string, unknown>,
): NormalizedReaWebhookEvent[] {
  const events = body.events
  if (!Array.isArray(events)) {
    return []
  }

  const normalized: NormalizedReaWebhookEvent[] = []

  for (const item of events) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }

    const record = item as Record<string, unknown>
    const resourceUrl = readString(record.resourceUrl)
    const resourceId = readString(record.resourceId)
    const eventId = readString(record.eventId)
    const eventType = readString(record.eventType)
    const eventCategory = readString(record.eventCategory)
    const ownerId = readString(record.ownerId)
    const ownerType = readString(record.ownerType)
    const subscriptionId = readString(record.subscriptionId)
    const eventTime = readString(record.eventTime)

    if (
      !resourceUrl ||
      !resourceId ||
      !eventId ||
      !eventType ||
      !eventCategory ||
      !ownerId ||
      !ownerType ||
      !subscriptionId ||
      !eventTime
    ) {
      continue
    }

    normalized.push({
      resourceUrl,
      resourceId,
      eventTime,
      eventId,
      eventType,
      eventCategory,
      ownerId,
      ownerType,
      subscriptionId,
    })
  }

  return normalized
}

export function transformReaEnquiryRecord(
  enquiry: ReaEnquiryRecord,
): ReaEnquiryEntity {
  const { first_name, last_name } = splitFullName(enquiry.contactDetails?.fullName)

  const sourceParts = [
    enquiry.source?.type,
    enquiry.source?.name,
  ].filter((part) => typeof part === 'string' && part.trim())

  return {
    rea_enquiry_id: enquiry.id,
    rea_agency_id: enquiry.agencyId,
    enquiry_type: enquiry.type ?? null,
    comments: enquiry.comments ?? null,
    first_name,
    last_name,
    email: enquiry.contactDetails?.email ?? null,
    phone: enquiry.contactDetails?.phone ?? null,
    postcode: enquiry.contactDetails?.postcode ?? null,
    preferred_contact_method: enquiry.contactDetails?.preferredContactMethod ?? null,
    received_at: enquiry.receivedAt ?? null,
    processed_at: enquiry.processedAt ?? null,
    listing_id: enquiry.listing?.id ?? null,
    listing_address: enquiry.listing?.address ?? null,
    source: sourceParts.length > 0 ? sourceParts.join(' / ') : null,
  }
}

export function splitReaEnquiryEntities(
  enquiry: ReaEnquiryEntity,
): ReaSplitEnquiryEntities {
  return {
    customer: {
      first_name: enquiry.first_name,
      last_name: enquiry.last_name,
      email: enquiry.email,
      phone: enquiry.phone,
      preferred_contact_method: enquiry.preferred_contact_method,
    },
    property: {
      listing_id: enquiry.listing_id,
      address: enquiry.listing_address,
    },
    enquiry: {
      rea_enquiry_id: enquiry.rea_enquiry_id,
      rea_agency_id: enquiry.rea_agency_id,
      enquiry_type: enquiry.enquiry_type,
      comments: enquiry.comments,
      source: enquiry.source,
      received_at: enquiry.received_at,
      processed_at: enquiry.processed_at,
      postcode: enquiry.postcode,
      preferred_contact_method: enquiry.preferred_contact_method,
    },
  }
}

export function buildEnquiryCreatedPayload(params: {
  webhookEvent: NormalizedReaWebhookEvent
  agency: ReaAgencyContext
  enquiry: ReaEnquiryRecord
}): ReaEnquiryEventPayload {
  return {
    webhook: {
      event_type: params.webhookEvent.eventType,
      event_id: params.webhookEvent.eventId,
      event_time: params.webhookEvent.eventTime,
      owner_id: params.webhookEvent.ownerId,
      subscription_id: params.webhookEvent.subscriptionId,
    },
    agency: {
      agency_id: params.agency.agency_id,
      integration_id: params.agency.integration_id,
    },
    enquiry: transformReaEnquiryRecord(params.enquiry),
  }
}

/**
 * Content fingerprint for collapsing REA EnquiryCreated double-fires.
 * REA can emit two webhooks ~100ms apart with different event_id / enquiry id
 * but the same contact, listing, type, and received_at.
 */
export function enquiryCreatedCorrelationId(
  enquiry: ReaEnquiryEntity,
): string | undefined {
  const email = (enquiry.email ?? '').trim().toLowerCase()
  const phone = (enquiry.phone ?? '').replace(/\s+/g, '')
  const listing = (
    enquiry.listing_id ??
    enquiry.listing_address ??
    ''
  )
    .trim()
    .toLowerCase()
  const receivedAt = enquiry.received_at ?? ''
  const enquiryType = enquiry.enquiry_type ?? ''

  if (!email && !phone) return undefined
  if (!receivedAt && !listing) return undefined

  return [
    'enquiry',
    enquiryType,
    email,
    phone,
    listing,
    receivedAt,
  ].join(':')
}

/**
 * The `enquiry.created` event for one enquiry, checked against its schema.
 * Used for a webhook and for a recovered enquiry, so both save the same way.
 *
 * @throws when the payload does not match the event schema
 */
export function prepareEnquiryCreatedEvent(params: {
  webhookEvent: NormalizedReaWebhookEvent
  agency: ReaAgencyContext
  enquiry: ReaEnquiryRecord
}): { payload: ReaEnquiryEventPayload; correlationId: string } {
  const payload = parseReaEventPayload(
    'enquiry.created',
    buildEnquiryCreatedPayload(params),
  )
  return {
    payload,
    correlationId:
      enquiryCreatedCorrelationId(payload.enquiry) ?? params.webhookEvent.eventId,
  }
}
