import type { ProvisionConfig } from 'skedyul'

import env from './env'
import * as channels from './channels'
import { relationships } from './crm'
import { calendar, calendarEvent, user, attendee } from './entities'
import * as pages from './pages'
import navigation from './pages/navigation'
import setup from './setup'
import * as workflows from './workflows'

const config: ProvisionConfig = {
  env,
  navigation,
  entities: [calendar, calendarEvent, user, attendee],
  channels: Object.values(channels),
  setup,
  workflows: Object.values(workflows),
  pages: Object.values(pages),
  relationships,
}

export default config
