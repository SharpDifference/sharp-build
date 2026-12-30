import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyFlags, type CharInfo, type SocialPost } from '@vx/modkit/shared'
import type { PostFiling } from '@vx/modkit/renderer'
import { pairKeyOf } from '@shared/npcRelationships'
import { character, charInfo, restoreApi, stubApi } from './fixtures'
import { READER_TAG } from '../src/shared/bunnyfeedsAbout'

vi.mock('../src/renderer/stores/jobStore', () => ({ useJobStore: {} }))

const { useGameStore } = await import('../src/renderer/stores/gameStore')
const { commentData, postData } = await import('../src/renderer/stores/bunnyfeedsData')
const { fileAboutPost, forgetAboutPlans, planStandaloneAboutPost } = await import('../src/renderer/stores/bunnyfeedsAbout')

/** A character's save entry with the given flags set. */
function info(flags: Partial<CharInfo['flags']>, over: Partial<CharInfo> = {}): CharInfo {
  return charInfo({ flags: { ...emptyFlags(), hasMet: true, ...flags }, nameKnown: true, ...over })
}

/** A post on its way to the poster's feed, as the game hands it to the mods. */
function filing(reply: Record<string, unknown>): PostFiling {
  const post: SocialPost = { id: 'new', text: String(reply.text), date: 3, time: 0, likes: 4 }
  return { charId: 'ami', post, reply, held: false, featured: false }
}

beforeEach(() => {
  stubApi({ jobs: { onProgress: () => () => {} } })
  useGameStore.getState().reset()
  forgetAboutPlans()
  // Ami, his girlfriend who shares him, posts; Ana, her friend with a crush on him, comments;
  // Lisa, his girlfriend who does not share him, is Ana's friend and is tagged in.
  useGameStore.setState({
    playthroughId: 'one', date: 3, time: 0, playerFirstName: 'Minato',
    chars: ['ami', 'ana', 'lisa'],
    characters: {
      ami: character({ charId: 'ami', firstName: 'Ami', lastName: 'Sato' }),
      ana: character({ charId: 'ana', firstName: 'Ana', lastName: 'Reyes' }),
      lisa: character({ charId: 'lisa', firstName: 'Lisa', lastName: 'Park' })
    },
    charKeyToId: { ami_sato: 'ami', ana_reyes: 'ana', lisa_park: 'lisa' },
    charInfo: {
      ami: info({ isLover: true, harem: true }, { handle: 'amis' }),
      ana: info({ hasCrush: true }, { handle: 'ana.r' }),
      lisa: info({ isLover: true }, { handle: 'lisap' })
    },
    npcRelationships: { [pairKeyOf('ami', 'ana')]: { affinity: 6 }, [pairKeyOf('ana', 'lisa')]: { affinity: 6 } }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  restoreApi()
})

describe('filing a post about the reader', () => {
  it('counts a cast whose post is still out against the weekly cooldown', () => {
    const { ami, lisa } = useGameStore.getState().characters
    expect(planStandaloneAboutPost([ami, lisa])).not.toBeNull()
    expect(planStandaloneAboutPost([lisa, ami])).toBeNull()
    forgetAboutPlans()
  })

  it('marks it, turns its tags into handles, keeps the planned thread and holds the hurt memories', () => {
    expect(planStandaloneAboutPost([useGameStore.getState().characters.ami])?.voices.map(one => one.character.charId))
      .toEqual(['lisa', 'ana'])
    // While her post is still out, another scene cannot pick her and take over its plan.
    expect(planStandaloneAboutPost([useGameStore.getState().characters.ami])).toBeNull()
    const one = filing({
      char: 'ami_sato', text: 'thanks for carrying me home @reader', aboutReader: true,
      comments: [
        { from: 'lisa_park', text: 'excuse me??' },
        { from: 'ana_reyes', text: 'hey @lisa_park, i thought u and @reader were together??' },
        { from: 'lisa_park', text: 'we are.' },
        { from: '', text: 'popcorn' },
        { from: '', text: 'more popcorn' },
        { from: '', text: 'even more popcorn' }
      ]
    })
    expect(fileAboutPost(one)).toBe(true)
    expect(one.post.text).toBe('thanks for carrying me home @minato')
    expect(postData.read(one.post)).toMatchObject({ aboutReader: true, taggedLate: true, stakeholders: ['lisa', 'ana'], tags: [READER_TAG] })
    const kept = one.post.comments ?? []
    expect(kept.map(comment => comment.text).slice(0, 2)).toEqual([
      'hey @lisap, i thought u and @minato were together??', 'we are.'
    ])
    expect(commentData.read(kept[0])).toMatchObject({ charId: 'ana', tags: ['lisa', READER_TAG] })
    expect(kept.length).toBeLessThanOrEqual(4)
    expect(postData.read(one.post).heldMemories?.map(memory => [memory.charId, memory.type, memory.posterId]))
      .toEqual([['lisa', 'disliked', 'ami'], ['ana', 'disliked', 'ami']])
    // The plan is spent: a second post by her is no longer about the reader.
    expect(fileAboutPost(filing({ char: 'ami_sato', text: 'again', aboutReader: true }))).toBe(false)
  })

  it('leaves a post that is not about the reader exactly as it came', () => {
    planStandaloneAboutPost([useGameStore.getState().characters.ami])
    const one = filing({ char: 'ami_sato', text: 'hi @reader', comments: [{ from: '', text: 'cute' }] })
    const before = structuredClone(one.post)
    expect(fileAboutPost(one)).toBe(false)
    expect(one.post).toEqual(before)
  })
})

it('leaves posts about the reader to Photo only from the version that files them', async () => {
  const { photoFilesAboutPosts } = await import('../src/shared/bunnyfeeds')
  expect(photoFilesAboutPosts('1.10.0')).toBe(false)
  expect(photoFilesAboutPosts('1.11.0')).toBe(true)
  expect(photoFilesAboutPosts('2.0.0')).toBe(true)
  expect(photoFilesAboutPosts(undefined)).toBe(false)
})
