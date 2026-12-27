import type { GoogleService } from './types'

export interface GoogleServiceScopeConfig {
  service: GoogleService
  /** The app can request this service. */
  enabled: boolean
  /** Requested on the first connect. Others are added later (e.g. "Connect Gmail"). */
  default: boolean
  scopes: string[]
  description: string
}

export const GOOGLE_SERVICE_SCOPES: GoogleServiceScopeConfig[] = [
  {
    service: 'calendar',
    enabled: true,
    default: true,
    scopes: [
      'https://www.googleapis.com/auth/calendar',
      'https://www.googleapis.com/auth/userinfo.email',
    ],
    description: 'Google Calendar read/write and account email',
  },
  {
    service: 'gmail',
    enabled: true,
    default: false,
    // Read mail and history, send, and watch for changes. Not full access.
    scopes: [
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/userinfo.email',
    ],
    description: 'Gmail as a communication channel: read, send and watch the mailbox',
  },
  {
    service: 'drive',
    enabled: false,
    default: false,
    scopes: ['https://www.googleapis.com/auth/drive'],
    description: 'Google Drive (not enabled in v1)',
  },
]

/** Services requested on the first connect. */
export function getEnabledServices(): GoogleService[] {
  return GOOGLE_SERVICE_SCOPES.filter((entry) => entry.enabled && entry.default).map(
    (entry) => entry.service,
  )
}

/** Services the granted OAuth scopes fully cover. */
export function servicesGrantedBy(
  requested: GoogleService[],
  grantedScopes: string[] | null,
): GoogleService[] {
  if (!grantedScopes) return requested
  const granted = new Set(grantedScopes)
  return requested.filter((service) => {
    const config = GOOGLE_SERVICE_SCOPES.find((entry) => entry.service === service)
    return !!config?.enabled && config.scopes.every((scope) => granted.has(scope))
  })
}

export function getOAuthScopesForServices(services: GoogleService[]): string[] {
  const scopeSet = new Set<string>()

  for (const service of services) {
    const config = GOOGLE_SERVICE_SCOPES.find((entry) => entry.service === service)
    if (!config?.enabled) {
      continue
    }
    for (const scope of config.scopes) {
      scopeSet.add(scope)
    }
  }

  return [...scopeSet]
}

export function getDefaultOAuthScopes(): string[] {
  return getOAuthScopesForServices(getEnabledServices())
}

export function parseEnabledServices(raw: string | undefined): GoogleService[] {
  if (!raw) {
    return getEnabledServices()
  }

  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return getEnabledServices()
    }

    return parsed.filter(
      (value): value is GoogleService =>
        value === 'calendar' || value === 'gmail' || value === 'drive',
    )
  } catch {
    return getEnabledServices()
  }
}
