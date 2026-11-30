/**
 * Environment Variables
 *
 * All environment variables with their scope:
 * - 'provision': Developer-configured, shared across all installations
 * - 'install': User-configured during app installation
 */

import { defineEnv } from 'skedyul'

export default defineEnv({
  TWILIO_ACCOUNT_SID: {
    label: 'Twilio Account SID',
    scope: 'provision',
    required: true,
    visibility: 'encrypted',
    description: 'Your Twilio Account SID from the Twilio Console',
    placeholder: 'ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  },
  TWILIO_AUTH_TOKEN: {
    label: 'Twilio Auth Token',
    scope: 'provision',
    required: true,
    visibility: 'encrypted',
    description: 'Your Twilio Auth Token from the Twilio Console',
    placeholder: 'Your auth token',
  },
  TWILIO_API_KEY_SID: {
    label: 'Twilio API Key SID',
    scope: 'provision',
    required: false,
    visibility: 'encrypted',
    description:
      'Optional. A Twilio API key (Console → Account → API keys) to sign the short-lived tokens the Skedyul app connects with. Without one the app creates and rotates its own.',
    placeholder: 'SKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  },
  TWILIO_API_KEY_SECRET: {
    label: 'Twilio API Key Secret',
    scope: 'provision',
    required: false,
    visibility: 'encrypted',
    description: 'The secret shown once when the API key above was created',
    placeholder: 'Your API key secret',
  },
  TWILIO_PUSH_CREDENTIAL_SID_IOS: {
    label: 'Twilio Push Credential SID (iOS)',
    scope: 'provision',
    required: false,
    visibility: 'visible',
    description:
      'Optional. The Twilio push credential that wakes iPhones for incoming calls. Without it, the one named "Skedyul app (iOS)" is used (made by the platform\'s Terraform).',
    placeholder: 'CRxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  },
  TWILIO_PUSH_CREDENTIAL_SID_ANDROID: {
    label: 'Twilio Push Credential SID (Android)',
    scope: 'provision',
    required: false,
    visibility: 'visible',
    description:
      'Optional. The Twilio push credential that wakes Android phones for incoming calls. Without it, the one named "Skedyul app (Android)" is used (made by the platform\'s Terraform).',
    placeholder: 'CRxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  },
  TWILIO_CALL_FORWARD_USERNAME: {
    label: 'Call Forward Username',
    scope: 'provision',
    required: false,
    visibility: 'encrypted',
    description: 'Username for call forwarding authentication',
    placeholder: 'Optional username',
  },
  TWILIO_CALL_FORWARD_PASSWORD: {
    label: 'Call Forward Password',
    scope: 'provision',
    required: false,
    visibility: 'encrypted',
    description: 'Password for call forwarding authentication',
    placeholder: 'Optional password',
  },
  GOOGLE_MAPS_API_KEY: {
    label: 'Google Maps API Key',
    scope: 'provision',
    required: true,
    visibility: 'encrypted',
    description: 'Google Maps API key for geocoding addresses (enable Geocoding API)',
    placeholder: 'AIzaSy...',
  },
  TRANSCRIPTION_ENGINE: {
    label: 'Transcription Engine',
    scope: 'provision',
    required: false,
    visibility: 'visible',
    description:
      'Twilio Real-Time Transcription speech-to-text provider for calls ("deepgram" or "google"). Defaults to "deepgram".',
    placeholder: 'deepgram',
  },
  MOCK_COMPLIANCE_AND_NUMBER: {
    label: 'Mock compliance and number provisioning',
    scope: 'provision',
    required: false,
    visibility: 'visible',
    description:
      'When set to "true", compliance submission and phone number purchase use hardcoded test data instead of Twilio (does not affect SMS sends — use Mock outbound messages for that)',
    placeholder: 'true',
  },
  MOCK_OUTBOUND_MESSAGES: {
    label: 'Mock outbound messages',
    scope: 'provision',
    required: false,
    visibility: 'visible',
    description:
      'When set to "true", SMS send tools skip Twilio and return mock success responses (safe for testing bulk and single sends)',
    placeholder: 'true',
  },
  COST_PER_SMS: {
    label: 'Cost per SMS (USD)',
    scope: 'provision',
    required: false,
    visibility: 'visible',
    default: '0.07',
    description: 'Retail price per SMS segment in USD (used for cost estimates and billing)',
    placeholder: '0.07',
  },
})
