import type { ToolDefinition } from 'skedyul'
import { z, isRuntimeContext } from 'skedyul'
import { syncMetaChannelSetup } from '../lib/channel_setup'
import { createSuccessResponse, createValidationError } from '../lib/response'

const SyncChannelSetupInputSchema = z.object({})

const SyncChannelSetupOutputSchema = z.object({
  status: z.string(),
  connection: z.string(),
  pages: z.number(),
  instagram: z.number(),
  whatsapp: z.number(),
})

type SyncChannelSetupInput = z.infer<typeof SyncChannelSetupInputSchema>
type SyncChannelSetupOutput = z.infer<typeof SyncChannelSetupOutputSchema>

/**
 * Reports the Meta connection and the Pages, Instagram accounts and WhatsApp
 * numbers the account can add to Settings → Communication. The platform runs
 * it (each channel's `management.sync`) when that page opens.
 */
export const syncChannelSetupRegistry: ToolDefinition<SyncChannelSetupInput, SyncChannelSetupOutput> = {
  name: 'sync_channel_setup',
  label: 'Sync Communication settings',
  description:
    'Reports the Meta connection and the Pages, Instagram accounts and WhatsApp numbers that can be added to Settings → Communication.',
  inputSchema: SyncChannelSetupInputSchema,
  outputSchema: SyncChannelSetupOutputSchema,
  handler: async (_input, context) => {
    if (!isRuntimeContext(context)) {
      return createValidationError('This tool can only be called in a runtime context')
    }
    const result = await syncMetaChannelSetup(context.env)
    return createSuccessResponse({ status: 'success', ...result })
  },
}
