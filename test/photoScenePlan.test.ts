import { describe, expect, it } from 'vitest'
import { planScenePost, type ScenePostInput } from '../src/shared/photoScenePlan'

const a = { charId: 'a', nameKnown: true, contact: true, readerFriend: true }
const b = { charId: 'b', nameKnown: true, contact: true, readerFriend: false }
const c = { charId: 'c', nameKnown: false, contact: true, readerFriend: true }
const base: ScenePostInput = {
  cast: [a, b, c],
  relationships: { 'a|b': { affinity: 6 }, 'a|c': { affinity: 6 } },
  date: 10,
  alreadyPosted: false,
  cooldown: [],
  limit: 2,
  photos: true,
  anima: false,
  readerDrawn: true,
  postsAboutReader: false
}
const first = () => 0
const last = () => 0.99

describe('planning a scene post', () => {
  it('skips a slot with a scene post or no known contact', () => {
    expect(planScenePost({ ...base, alreadyPosted: true }, first)).toBeNull()
    expect(planScenePost({ ...base, cast: [{ ...a, contact: false }, c] }, first)).toBeNull()
  })

  it('rotates away from a recent poster for eight days while another is available', () => {
    expect(planScenePost({ ...base, cast: [{ ...a, lastPostDate: 3 }, b] }, first)?.poster).toBe('b')
    expect(planScenePost({ ...base, cast: [{ ...a, lastPostDate: 2 }, b] }, first)?.poster).toBe('a')
    expect(planScenePost({ ...base, cast: [{ ...a, lastPostDate: 10 }] }, first)?.poster).toBe('a')
    expect(planScenePost(base, last)?.poster).toBe('b')
  })

  it('shares a photo with known friends, or takes one of them, subject to cooldown', () => {
    expect(planScenePost({ ...base, limit: 1 }, first)?.candidates).toEqual(['b'])
    expect(planScenePost({ ...base, limit: 1, cooldown: [['b', 'a']] }, first)?.candidates).toEqual([])
    expect(planScenePost({ ...base, readerDrawn: false }, first)?.candidates).toEqual(['b'])
    expect(planScenePost({ ...base, limit: 4 }, first)?.candidates).toEqual(['reader', 'b'])
    expect(planScenePost({ ...base, limit: 4, cooldown: [['reader', 'b', 'a']] }, first)?.candidates).toEqual(['reader'])
  })

  it('on Anima puts the known scene cast beside the reader, leaving out an enemy', () => {
    const d = { ...b, charId: 'd' }
    const e = { ...b, charId: 'e' }
    const plan = planScenePost({
      ...base, anima: true, limit: 4, cast: [a, b, c, d, e], relationships: { 'd|e': { affinity: -6 } }
    }, first)
    expect(plan?.candidates).toContain('b')
    expect(plan?.candidates).not.toContain('c')
    expect(plan?.candidates.filter(id => id === 'd' || id === 'e')).toHaveLength(1)
    expect(plan?.candidates[0]).toBe('reader')
  })

  it('returns to known friends when the wait leaves the reader out of an Anima group', () => {
    const plan = planScenePost({
      ...base, anima: true, limit: 3, cast: [a, b, { ...b, charId: 'd' }],
      cooldown: [['a', 'reader', 'b'], ['a', 'reader', 'd']]
    }, first)
    expect(plan?.candidates).toEqual(['b'])
  })

  it.each([
    { anima: false, limit: 2, size: 2, cutoff: 0.5 },
    { anima: true, limit: 4, size: 2, cutoff: 0.5 },
    { anima: true, limit: 4, size: 3, cutoff: 0.3 },
    { anima: true, limit: 4, size: 4, cutoff: 0.05 }
  ])('rolls for $size eligible people (Anima $anima)', ({ anima, limit, size, cutoff }) => {
    const friend = { ...b, contact: false }
    const cast = [a, friend, { ...friend, charId: 'd' }]
    const input = {
      ...base, anima, limit, postsAboutReader: true,
      cast: anima ? cast.slice(0, size - 1) : cast
    }
    expect(planScenePost(input, () => cutoff - 0.001)?.format).toBe('text')
    expect(planScenePost(input, () => cutoff)?.format).toBe('photo')
  })

  it('offers a reader photo to a friend, and uses words when a planned reader photo is unavailable', () => {
    const about = { ...base, postsAboutReader: true, cast: [a, { ...b, contact: false }] }
    expect(planScenePost(about, first)).toMatchObject({ aboutReader: true, format: 'text', candidates: ['reader'] })
    expect(planScenePost(about, last)?.format).toBe('photo')
    expect(planScenePost({ ...about, limit: 1 }, last)).toMatchObject({ format: 'text', candidates: ['b'] })
    expect(planScenePost({ ...about, photos: false }, last)?.format).toBe('text')
    expect(planScenePost({ ...base, postsAboutReader: true }, last)).toMatchObject({
      poster: 'b', aboutReader: false, format: 'photo'
    })
  })
})
