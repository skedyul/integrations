import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { withAddedStatus } from '../channel_setup_handles.ts'

describe('withAddedStatus', () => {
  it('marks assets with a channel as added and links the channel', () => {
    const items = withAddedStatus(
      [
        { id: 'PN1', identifier: '+61400000001', title: '+61 400 000 001' },
        { id: 'PN2', identifier: '+61400000002', title: '+61 400 000 002', subtitle: 'Front desk' },
      ],
      new Map([['+61400000001', 'ch_1']]),
    )
    assert.deepEqual(items, [
      { id: 'PN1', title: '+61 400 000 001', status: 'added', communicationChannelId: 'ch_1' },
      { id: 'PN2', title: '+61 400 000 002', subtitle: 'Front desk', status: 'available', communicationChannelId: null },
    ])
  })
})
