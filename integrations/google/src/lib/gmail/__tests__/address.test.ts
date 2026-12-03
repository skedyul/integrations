import { describe, expect, it } from '@jest/globals'
import {
  decodeHeaderValue,
  encodeHeaderValue,
  formatAddressList,
  parseAddress,
  parseAddressList,
  parseMessageIdList,
} from '../address'

describe('parseAddressList', () => {
  it('reads names, quotes, commas inside quotes and bare addresses', () => {
    expect(
      parseAddressList('"Cooper, Jane" <Jane@Example.com>, tom@x.com, Sam Lee <sam@y.org>'),
    ).toEqual([
      { address: 'jane@example.com', name: 'Cooper, Jane' },
      { address: 'tom@x.com' },
      { address: 'sam@y.org', name: 'Sam Lee' },
    ])
  })

  it('drops duplicates and empty groups', () => {
    expect(parseAddressList('undisclosed-recipients:;')).toEqual([])
    expect(parseAddressList('a@x.com, A@X.com')).toEqual([{ address: 'a@x.com' }])
  })

  it('reads group members', () => {
    expect(parseAddressList('Team: a@x.com, b@x.com;')).toEqual([
      { address: 'a@x.com' },
      { address: 'b@x.com' },
    ])
  })

  it('reads encoded display names', () => {
    expect(parseAddress('=?UTF-8?B?Sm9zw6k=?= <jose@x.com>')).toEqual({
      address: 'jose@x.com',
      name: 'José',
    })
  })

  it('returns nothing for garbage', () => {
    expect(parseAddress('not an address')).toBeNull()
  })
})

describe('header encoding', () => {
  it('round-trips non-ASCII text', () => {
    const encoded = encodeHeaderValue('Re: Café booking ☕')
    expect(encoded).toMatch(/^=\?UTF-8\?B\?/)
    expect(decodeHeaderValue(encoded)).toBe('Re: Café booking ☕')
  })

  it('leaves ASCII alone and decodes Q words across whitespace', () => {
    expect(encodeHeaderValue('Hello')).toBe('Hello')
    expect(decodeHeaderValue('=?iso-8859-1?Q?Caf=E9?= =?iso-8859-1?Q?_ok?=')).toBe('Café ok')
  })

  it('quotes names that need it', () => {
    expect(formatAddressList([{ address: 'j@x.com', name: 'Cooper, Jane' }, { address: 'b@x.com' }])).toBe(
      '"Cooper, Jane" <j@x.com>, b@x.com',
    )
  })

  it('reads Message-ID lists', () => {
    expect(parseMessageIdList('<a@x>\r\n <b@y>')).toEqual(['<a@x>', '<b@y>'])
    expect(parseMessageIdList(undefined)).toEqual([])
  })
})
