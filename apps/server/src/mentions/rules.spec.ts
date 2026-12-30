import { describe, expect, it } from 'vitest'

import { matches } from './rules.js'

const garden = { id: 'garden', name: 'Garden club' }
const help = { id: 'help', name: 'help' }
const sam = { id: 'sam', name: 'Sam', username: 'sam' }
const mention = {
  server: garden,
  place: { id: 'help', name: 'help', parent: null },
  author: { id: 'sam', name: 'Sam', bot: false },
}

describe('a rule for one server', () => {
  const rule = { serverId: 'garden', channels: null, people: null }

  it.each([
    ['a mention there', {}, true],
    ['a mention on another server', { server: { id: 'studio', name: 'Studio' } }, false],
    ['a direct message', { server: null }, false],
    ['a mention by a bot', { author: { ...mention.author, bot: true } }, false],
  ])('decides on %s', (_, change, expected) => {
    expect(matches(rule, { ...mention, ...change })).toBe(expected)
  })
})

describe('a rule for one channel', () => {
  const rule = { serverId: 'garden', channels: [help], people: null }

  it.each([
    ['the channel', { id: 'help', name: 'help', parent: null }, true],
    ['a thread of the channel', { id: 'beans', name: 'beans', parent: help }, true],
    ['another channel', { id: 'plants', name: 'plants', parent: null }, false],
  ])('decides on %s', (_, place, expected) => {
    expect(matches(rule, { ...mention, place })).toBe(expected)
  })
})

describe('a rule for direct messages from one person', () => {
  const rule = { serverId: null, channels: null, people: [sam] }

  it.each([
    ['a direct message from them', { server: null }, true],
    ['one from somebody else', { server: null, author: { id: 'alex', name: 'Alex', bot: false } }, false],
    ['their mention on a server', {}, false],
  ])('decides on %s', (_, change, expected) => {
    expect(matches(rule, { ...mention, ...change })).toBe(expected)
  })
})
