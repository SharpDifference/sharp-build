import { describe, expect, it, vi } from 'vitest'
import { pairKeyOf } from '@shared/npcRelationships'
import type { NpcRelationshipMap, SocialPost } from '@vx/modkit/shared'
import { charInfo } from './fixtures'
import {
  answeredComments,
  castOnCooldown,
  convertTags,
  jealousOf,
  keepAboutComments,
  nextAboutPoster,
  planAboutThread,
  READER_TAG,
  stakeOf,
  type AboutThread,
  type ReaderTie
} from '../src/shared/bunnyfeedsAbout'

vi.mock('../src/renderer/stores/jobStore', () => ({ useJobStore: {} }))
const { postData, readerHistory } = await import('../src/renderer/stores/bunnyfeedsData')

/** A character as the post reads her: friendly and nothing more unless told. */
function tie(charId: string, over: Partial<Omit<ReaderTie, 'flags'>> & { flags?: Partial<ReaderTie['flags']> } = {}): ReaderTie {
  return {
    charId,
    promiscuous: false,
    disposition: 'friendly',
    ex: false,
    ...over,
    flags: { isLover: false, hasCrush: false, benefits: false, harem: false, ...over.flags }
  }
}

/** Pairs at the given affinities: 5 is friends, -5 enemies. */
function pairs(entries: Record<string, number>): NpcRelationshipMap {
  return Object.fromEntries(Object.entries(entries).map(([pair, affinity]) => {
    const [a, b] = pair.split('-')
    return [pairKeyOf(a, b), { affinity }]
  }))
}

const ids = (thread: AboutThread): string[] => thread.stakeholders.map(one => one.charId)

describe('jealousy and stake over the reader', () => {
  it('makes his lover, crush or benefits jealous unless she shares him', () => {
    expect(jealousOf(tie('a', { flags: { isLover: true } }))).toBe(true)
    expect(jealousOf(tie('a', { flags: { hasCrush: true } }))).toBe(true)
    expect(jealousOf(tie('a', { flags: { benefits: true } }))).toBe(true)
    expect(jealousOf(tie('a', { flags: { isLover: true, harem: true } }))).toBe(false)
    expect(jealousOf(tie('a', { flags: { hasCrush: true }, promiscuous: true }))).toBe(false)
    // A promiscuous lover who has not agreed to share him is closed to him, and jealous.
    expect(jealousOf(tie('a', { flags: { isLover: true }, promiscuous: true }))).toBe(true)
    expect(jealousOf(tie('a'))).toBe(false)
  })

  it('scores the strongest tie plus jealousy, and nothing for an ex or the poster', () => {
    expect(stakeOf(tie('lisa', { flags: { isLover: true } }), 'ami')).toBe(6)
    expect(stakeOf(tie('lisa', { flags: { isLover: true } }), 'lisa')).toBe(0)
    expect(stakeOf(tie('ana', { flags: { hasCrush: true } }), 'ami')).toBe(3)
    expect(stakeOf(tie('dee', { flags: { isLover: true, harem: true } }), 'ami')).toBe(3)
    expect(stakeOf(tie('ros', { disposition: 'hostile' }), 'ami')).toBe(1)
    expect(stakeOf(tie('nel', { disposition: 'neutral' }), 'ami')).toBe(0)
    expect(stakeOf(tie('exa', { disposition: 'hostile', ex: true }), 'ami')).toBe(0)
  })
})

describe('who comments under a post about the reader', () => {
  it('takes up to three of the poster\'s friends by stake, a tie to the one closer to her', () => {
    const thread = planAboutThread({
      posterId: 'ami',
      ties: [
        tie('low'), tie('near'), tie('crush', { flags: { hasCrush: true } }), tie('far'),
        tie('stranger', { flags: { hasCrush: true } })
      ],
      relationships: pairs({ 'ami-low': 4, 'ami-near': 9, 'ami-crush': 5, 'ami-far': 5 })
    }, () => 0)
    expect(ids(thread)).toEqual(['crush', 'near', 'far'])
    expect(thread.followers).toBe(1)
  })

  it('tags in a girl he is cheating on only through a friend of hers, in place of a lower stake', () => {
    const relationships = pairs({ 'ami-ana': 5, 'ami-one': 5, 'ami-two': 5, 'ana-lisa': 6, 'ana-kim': 4 })
    const ties = [
      tie('ana', { flags: { hasCrush: true } }), tie('one'), tie('two'),
      tie('lisa', { flags: { isLover: true } }), tie('kim', { flags: { isLover: true } })
    ]
    const thread = planAboutThread({ posterId: 'ami', ties, relationships })
    // One girl tagged in at most: the one her tagger is closest to.
    expect(thread.stakeholders.find(one => one.charId === 'lisa')).toMatchObject({ taggedBy: 'ana', cheated: true })
    expect(ids(thread)).toEqual(['lisa', 'ana', 'one'])

    // Shared, she is not cheated on, and nobody tags her.
    const shared = planAboutThread({
      posterId: 'ami', relationships,
      ties: [tie('ana'), tie('lisa', { flags: { isLover: true, harem: true } })]
    })
    expect(ids(shared)).toEqual(['ana'])
  })

  it('leaves out a girl nobody in the thread would tag, and leaves followers alone with no stake', () => {
    const lonely = planAboutThread({
      posterId: 'ami', relationships: pairs({ 'ami-ana': 5 }),
      ties: [tie('ana'), tie('lisa', { flags: { isLover: true } })]
    })
    expect(ids(lonely)).toEqual(['ana'])
    const quiet = planAboutThread({
      posterId: 'ami', relationships: pairs({ 'ana-lisa': 5 }),
      ties: [tie('ana'), tie('lisa', { flags: { isLover: true } })]
    })
    expect(quiet).toEqual({ posterId: 'ami', stakeholders: [], followers: null })
  })
})

describe('taking turns to post about the reader', () => {
  it('picks whoever has gone longest, anyone who never has first, and a solo poster again', () => {
    const last = new Map([['lina', 20], ['ana', 12]])
    expect(nextAboutPoster(['lina', 'ana', 'ros'], last, () => 0)).toBe('ros')
    expect(nextAboutPoster(['lina', 'ana'], last)).toBe('ana')
    expect(nextAboutPoster(['lina'], last)).toBe('lina')
    expect(nextAboutPoster([], last)).toBeNull()
  })

  it('reads the turns and the casts off the marked posts, through a save and load', () => {
    const plain: SocialPost = { id: 'p1', text: 'hey', date: 3, time: 1, likes: 0 }
    const marked = postData.with(plain, { aboutReader: true, stakeholders: ['ana'], tags: [READER_TAG], cast: ['lina', 'ana'] })
    const tagging: SocialPost = {
      id: 'p2', text: 'later', date: 4, time: 0, likes: 0,
      comments: [{ id: 'c', handle: 'ana', emoji: '', text: 'x', at: 0, ex: { bunnyfeeds: { v: '1', data: { charId: 'ana', tags: [READER_TAG] } } } }]
    }
    const loaded = JSON.parse(JSON.stringify(charInfo({ feed: [marked, tagging] }))) as ReturnType<typeof charInfo>
    const history = readerHistory([{ charId: 'lina', posts: loaded.feed ?? [] }])
    expect([...history.lastPosted]).toEqual([['lina', 7]])
    expect(history.casts).toEqual([{ date: 3, cast: ['lina', 'ana'] }])
    // The same cast in any order waits out the cooldown; another cast does not.
    expect(castOnCooldown(history.casts, ['ana', 'lina'], 9, 7)).toBe(true)
    expect(castOnCooldown(history.casts, ['ana', 'lina'], 10, 7)).toBe(false)
    expect(castOnCooldown(history.casts, ['lina'], 9, 7)).toBe(false)
  })
})

describe('tags in a post about the reader', () => {
  const people = { ana_reyes: { charId: 'ana', handle: 'ana.r' }, lisa_park: { charId: 'lisa', handle: 'lisap' } }

  it('turns keys into handles, keeps punctuation, and drops the @ off an unknown word', () => {
    expect(convertTags('hey @Reader, @ana_reyes\'s pic @lisa_park. @nobody', people, 'minato')).toEqual({
      text: 'hey @minato, @ana.r\'s pic @lisap. nobody',
      tags: [READER_TAG, 'ana', 'lisa']
    })
  })
})

describe('the comments kept under a post about the reader', () => {
  const thread: AboutThread = {
    posterId: 'ami',
    stakeholders: [
      { charId: 'lisa', stake: 6, jealous: true, cheated: true, taggedBy: 'ana' },
      { charId: 'ana', stake: 3, jealous: true, cheated: false }
    ],
    followers: 1
  }

  it('drops an unplanned commenter, extra followers, and a tagged-in girl nobody tagged yet', () => {
    const kept = keepAboutComments([
      { charId: 'lisa', text: 'early', tags: [] },
      { charId: 'stray', text: 'who', tags: [] },
      { text: 'popcorn', tags: [] },
      { text: 'more popcorn', tags: [] },
      { charId: 'ana', text: '@lisa', tags: ['lisa'] },
      { charId: 'lisa', text: 'excuse me', tags: [] },
      { charId: 'ami', text: 'lol', tags: [] }
    ], thread, 3)
    expect(kept.map(one => one.text)).toEqual(['popcorn', '@lisa', 'excuse me', 'lol'])
  })
})

describe('the post slice of a post about the reader', () => {
  it('reads an older slice unchanged and drops malformed new fields', () => {
    const older = { threadedThrough: 4, heldMemories: [] }
    const post = { id: 'p', text: 't', date: 1, time: 0 as const, likes: 0, ex: { bunnyfeeds: { v: '1', data: older } } }
    expect(postData.read(post)).toEqual(older)
    expect(postData.read(postData.with(post, postData.read(post))).threadedThrough).toBe(4)
    const junk = { ...post, ex: { bunnyfeeds: { v: '1', data: { aboutReader: 'yes', stakeholders: 'ana', tags: [1, ' ', 'ana'] } } } }
    expect(postData.read(junk)).toEqual({ tags: ['ana'] })
  })
})

describe('a comment answering another under a post about the reader', () => {
  it('files one that opens with a tag under the latest comment by whoever it tags', () => {
    expect(answeredComments([
      { charId: 'tulip', text: 'aww @reader', tags: ['reader'] },
      { text: 'who is that?', tags: [] },
      { charId: 'tulip', text: 'so mean', tags: [] },
      { charId: 'miku', text: '@tulip.sasaki back off', tags: ['tulip'] },
      { charId: 'miku', text: 'thanks @tulip.sasaki', tags: ['tulip'] },
      { charId: 'tulip', text: '@tulip.sasaki me', tags: ['tulip'] },
      { charId: 'gwen', text: '@miku.h hi', tags: ['miku'] },
      { charId: 'gwen', text: '@rosalie hi', tags: ['rosalie'] }
    ])).toEqual([null, null, null, 2, null, null, 4, null])
  })
})
