import { feedRecall } from '../src/renderer/stores/bunnyfeedsRecall'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFeedThreadsPrompt } from '../src/renderer/prompts/bunnyfeedsPrompt'
import { armFeedThreads } from '../src/renderer/stores/bunnyfeedsThreads'
import { useGameStore } from '../src/renderer/stores/gameStore'
import { useGrabBagStore } from '../src/renderer/stores/grabBagStore'
import { FEED_HANDLE_BAG, FEED_EMOJI_BAG } from '../src/renderer/prompts/feedRandoms'
import { useModsStore } from '../src/renderer/stores/modsStore'
import { writesSettled } from '../src/renderer/stores/loop/saves'
import { commentData, postData } from '../src/renderer/stores/bunnyfeedsData'
import { charKeyOf } from '@vx/modkit/shared'
import { resetLoopState } from '../src/renderer/stores/loop/state'
import { character, restoreApi, stubApi } from './fixtures'
import { legacyCharInfo as charInfo, type LegacyBunnyPost } from './bunnyfeedsFixtures'

// Photo Feature is a separate mod, not part of this build: its switch alone stands for it being
// installed, so the picture it leaves on a post is read only while that switch is on.
vi.mock('@vx/modkit/renderer', async (original) => {
  const kit = await original<typeof import('@vx/modkit/renderer')>()
  const { useModsStore: mods } = await import('../src/renderer/stores/modsStore')
  return {
    ...kit,
    modIsOn: (id: string, record?: Parameters<typeof kit.modIsOn>[1]) =>
      id === 'photo-feature' ? mods.getState().switches.on[id] === true : kit.modIsOn(id, record)
  }
})

// The thread call needs no generation-job subscription.
vi.mock('../src/renderer/stores/jobStore', () => ({ useJobStore: {} }))
vi.mock('../src/renderer/prompts/bunnyfeedsPrompt', () => ({
  buildFeedThreadsPrompt: vi.fn(() => ({}))
}))
vi.mock('../src/renderer/stores/loop/promptState', () => ({
  lessNsfwTextNow: () => false,
  reader: () => ''
}))

beforeAll(async () => {
  await import('../src/renderer/modEntries/bunnyfeeds')
})

beforeEach(() => {
  useGameStore.getState().reset()
  resetLoopState()
  useGameStore.setState({ playthroughId: 'one' })
  useModsStore.setState({ switches: { on: { bunnyfeeds: true, 'photo-feature': true }, options: {} } })
  vi.clearAllMocks()
  stubApi({
    llm: { completeMod: async () => ({ ok: true, data: { replies: [], memories: [] } }) },
    saves: { autosave: async () => ({ ok: true, data: {} as never }) }
  })
})

afterEach(async () => {
  await writesSettled()
  vi.restoreAllMocks()
  useGameStore.getState().reset()
  resetLoopState()
  restoreApi()
})

/** The picture's companion reaches the thread call even when she is no friend of the poster. */
describe('feed thread picture context', () => {
  it.each([
    { with: 'other', present: true, name: 'Lia' },
    { with: undefined, present: true, name: undefined },
    { with: 'other', present: false, name: undefined }
  ])('passes the companion name for $with with character present: $present', async (test) => {
    useGameStore.setState({
      playthroughId: '1',
      date: 2,
      time: 0,
      chars: ['poster'],
      characters: {
        poster: character({ charId: 'poster' }),
        ...(test.present ? { other: character({ charId: 'other', firstName: 'Lia' }) } : {})
      },
      charInfo: {
        poster: charInfo({
          feed: [
            {
              id: 'post',
              text: 'At the stadium',
              date: 2,
              time: 0,
              likes: 0,
              ...{ photo: { tier: 'sfw', scene: 'her and her friend at the stadium', file: 'a.webp', with: test.with } },
              comments: [
                { id: 'mine', player: true, handle: 'you', emoji: '', text: 'Who is that?', at: 4 }
              ]
            }
          ]
        })
      }
    })

    await armFeedThreads()

    const prompt = vi.mocked(buildFeedThreadsPrompt)
    expect(prompt).toHaveBeenCalledOnce()
    const post = prompt.mock.calls[0][0].threads[0].post
    expect(post.picture).toBe('her and her friend at the stadium')
    if (test.name) expect(post.pictureWith).toBe(test.name)
    else expect(post).not.toHaveProperty('pictureWith')
  })

  it('gives old and sliced pictures the same prompt and kit companion lookup', async () => {
    const photo = { tier: 'everyday', scene: 'With her friend at the stadium', file: 'a.webp', with: 'other' }
    for (const present of [true, false]) {
      const results: unknown[] = []
      for (const attachment of [{ photo }, { ex: { 'photo-feature': { v: '1.7.1', data: photo } } }]) {
        vi.mocked(buildFeedThreadsPrompt).mockClear()
        useGameStore.setState({ playthroughId: '1', date: 2, time: 0, chars: ['poster'],
          characters: { poster: character({ charId: 'poster' }),
            ...(present ? { other: character({ charId: 'other', firstName: 'Lia' }) } : {}) },
          charInfo: { poster: charInfo({ feed: [{ id: 'post', text: 'At the stadium',
            date: 2, time: 0, likes: 0, ...attachment,
            comments: [{ id: 'mine', player: true, handle: 'you', emoji: '', text: 'Who?', at: 4 }] }] }) }
        })
        await armFeedThreads()
        const post = vi.mocked(buildFeedThreadsPrompt).mock.calls.at(-1)![0].threads[0].post
        results.push({ picture: post.picture, pictureWith: post.pictureWith })
      }
      expect(results[1]).toEqual(results[0])
      expect(results[0]).toEqual({ picture: photo.scene, pictureWith: present ? 'Lia' : undefined })
    }
  })

  it('leaves out a picture the feed is not showing', async () => {
    const shown = { tier: 'everyday', scene: 'At the stadium', file: 'a.webp' }
    const cases: [object, boolean][] = [
      [{ ...shown, pending: true }, true], [{ ...shown, failed: true }, true],
      [{ tier: 'everyday', scene: 'At the stadium' }, true], [shown, false]
    ]
    for (const [photo, photoOn] of cases) {
      vi.mocked(buildFeedThreadsPrompt).mockClear()
      useModsStore.setState({ switches: { on: { bunnyfeeds: true, 'photo-feature': photoOn }, options: {} } })
      useGameStore.setState({ playthroughId: '1', date: 2, time: 0, chars: ['poster'],
        characters: { poster: character({ charId: 'poster' }) },
        charInfo: { poster: charInfo({ feed: [{ id: 'post', text: 'At the stadium',
          date: 2, time: 0, likes: 0, ex: { 'photo-feature': { v: '1.7.1', data: photo } },
          comments: [{ id: 'mine', player: true, handle: 'you', emoji: '', text: 'Nice', at: 4 }] }] }) }
      })
      await armFeedThreads()
      const post = vi.mocked(buildFeedThreadsPrompt).mock.calls.at(-1)![0].threads[0].post
      expect(post).not.toHaveProperty('picture')
    }
  })

})

/** Filing a reply spends only the identity pieces it does not already have. */
describe('feed thread identity draws', () => {
  it.each([
    { from: 'poster', handle: 'known', bags: [] },
    { from: 'poster', handle: undefined, bags: [FEED_HANDLE_BAG] },
    { from: '@old', handle: 'known', bags: [] },
    { from: '', handle: 'known', bags: [FEED_HANDLE_BAG, FEED_EMOJI_BAG] },
    { from: 'poster', handle: 'known', bags: [], night: true }
  ])('keeps the existing identity for $from with poster handle $handle', async ({ from, handle, bags, night }) => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const draw = vi.spyOn(useGrabBagStore.getState(), 'drawMany')
    useGameStore.setState({
      date: 2,
      time: 0,
      chars: ['poster'],
      characters: { poster: character({ charId: 'poster' }) },
      charKeyToId: { poster: 'poster' },
      charInfo: {
        poster: charInfo({
          handle,
          feed: [{
            id: 'post', text: 'hi', date: 2, time: 0, likes: 0,
            comments: [
              { id: 'old', handle: 'old', emoji: '', text: 'hi', at: 3 },
              { id: 'mine', player: true, handle: 'you', emoji: '', text: 'hi', at: 4,
                replyTo: 'old' }
            ]
          }]
        })
      }
    })
    stubApi({ llm: { completeMod: async () => ({
      ok: true,
      data: { replies: [{ to: 'c2', from: from === 'poster'
        ? charKeyOf(character().firstName, character().lastName) : from, text: 'answer' }], memories: [] }
    }) }, saves: { autosave: async () => ({ ok: true, data: {} as never }) } })

    if (night) {
      useGameStore.setState({
        date: 3,
        time: 0,
        interlude: {
          now: { from: { date: 2, time: 1 }, to: { date: 3, time: 0 }, clock: 'late-night',
            owner: 'test', semesterIndex: 0, ledger: null },
          interlude: { lines: [], rows: [] },
          pick: () => {}
        }
      })
    }
    await armFeedThreads(night ? 'next' : 'now')

    expect(draw.mock.calls.map(([bag, , count]) => [bag, count]))
      .toEqual(bags.map(bag => [bag, 1]))
    const reply = useGameStore.getState().charInfo.poster.feed?.[0].comments?.at(-1)
    expect(reply?.text).toBe('answer')
    expect(commentData.read(reply!).night).toBe(night)
    if (night) expect(reply?.at).toBe(6)
    if (from === '@old') expect(reply).toMatchObject({ handle: 'old', emoji: '' })
  })
})

describe('feed threads across a held night', () => {
  const heldNight = {
    date: 3,
    time: 0 as const,
    interlude: {
      now: { from: { date: 2, time: 1 as const }, to: { date: 3, time: 0 as const }, clock: 'late-night' as const,
        owner: 'test', semesterIndex: 0, ledger: null },
      interlude: { lines: [], rows: [] },
      pick: () => {}
    }
  }

  function poster(comments: unknown[]): void {
    useGameStore.setState({
      date: 2,
      time: 1,
      chars: ['poster'],
      characters: { poster: character({ charId: 'poster' }) },
      charKeyToId: { poster: 'poster' },
      charInfo: { poster: charInfo({ handle: 'known', feed: [{ id: 'post', text: 'hi', date: 2, time: 0, likes: 0, comments }] as never }) }
    })
  }

  it('keeps an evening answer the evening\'s when the night opens before it is filed', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    poster([
      { id: 'old', handle: 'old', emoji: '', text: 'hi', at: 3 },
      { id: 'mine', player: true, handle: 'you', emoji: '', text: 'hi', at: 4, replyTo: 'old' }
    ])
    let answer: ((value: never) => void) | undefined
    stubApi({ llm: { completeMod: () => new Promise(resolve => { answer = resolve as (value: never) => void }) },
      saves: { autosave: async () => ({ ok: true, data: {} as never }) } })
    const armed = armFeedThreads('next')
    await vi.waitFor(() => expect(answer).not.toBe(undefined))
    useGameStore.setState(heldNight)
    answer!({ ok: true, data: { replies: [{ to: 'c2', from: '@old', text: 'answer' }], memories: [] } } as never)
    await armed

    const reply = useGameStore.getState().charInfo.poster.feed?.[0].comments?.at(-1)
    expect(reply?.text).toBe('answer')
    expect(commentData.read(reply!).night).toBeUndefined()
  })

  it('lets a follower whose answer the night shows reply to the reader', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    poster([
      { id: 'fan', handle: 'fan', emoji: '', text: 'cute', at: 6 },
      { id: 'mine', player: true, handle: 'you', emoji: '', text: 'thanks', at: 5, replyTo: 'fan' }
    ])
    useGameStore.setState(heldNight)
    stubApi({ llm: { completeMod: async () => ({
      ok: true, data: { replies: [{ to: 'c2', from: '@fan', text: 'anytime' }], memories: [] }
    }) }, saves: { autosave: async () => ({ ok: true, data: {} as never }) } })
    await armFeedThreads('next')

    const reply = useGameStore.getState().charInfo.poster.feed?.[0].comments?.at(-1)
    expect(reply).toMatchObject({ handle: 'fan', text: 'anytime' })
  })
})

describe('recalling a named poster’s thread', () => {
  const ami = character({ charId: 'ami', firstName: 'Ami' })
  const lina = character({ charId: 'lina', firstName: 'Lina', lastName: 'Park' })
  const comment = (id: string, charId: string, replyTo?: string, at = 1) => ({
    id, charId, handle: charId, replyTo, at, emoji: '', text: id
  })
  const post = (id: string, date: number, author: string) => ({
    id, date, time: 0 as const, likes: 0, text: id, comments: [comment(id + '-comment', author)]
  })

  it('requires visible participation, even when the reader names the poster and topic', () => {
    useGameStore.setState({
      date: 6, time: 0, chars: ['ami', 'lina'], characters: { ami, lina },
      charInfo: { ami: charInfo(), lina: charInfo({ handle: 'linap', feed: [
        post('beach', 1, 'ami'), post('library', 2, 'ami'), post('gym', 3, 'another'),
        post('tomorrow', 7, 'ami')
      ] }) }
    })
    expect(feedRecall([ami], 'I met Lina yesterday')).toEqual([])
    expect(feedRecall([ami], 'Lina posts every day')).toEqual([])
    expect(feedRecall([ami], "Lina's reply on somebody else's post")).toEqual([])
    expect(feedRecall([ami], 'Why did you say that on Alina’s post?')).toEqual([])
    expect(feedRecall([ami], 'Lina told me about another post')).toEqual([])
    expect(feedRecall([ami], 'Why did you say that on Lina’s post?').join(' ')).toContain('library-comment')
    expect(feedRecall([ami], "Lina Park's beach post").join(' ')).toContain('beach-comment')
    expect(feedRecall([ami], 'The post by @linap').join(' ')).toContain('library-comment')
    expect(feedRecall([lina], "Lina's post")).toEqual([])
  })

  it('keeps parents and direct replies, including a nested player exchange, and skips bystanders and pending replies', () => {
    const mine = { id: 'mine', player: true as const, handle: 'you', emoji: '', at: 1, text: 'original' }
    const comments = [
      mine, comment('question', 'ami', 'mine'), comment('answer', 'lina', 'question'),
      { ...mine, id: 'tag', replyTo: 'mine', text: '@ami follow-up' }, comment('response', 'ami', 'tag'),
      comment('bystander', 'other', 'mine'), comment('future', 'lina', 'question', 999),
      { ...mine, id: 'unread', replyTo: 'question', text: 'pending' }
    ]
    useGameStore.setState({
      date: 6, time: 0, chars: ['ami', 'lina'], characters: { ami, lina },
      charInfo: { ami: charInfo(), lina: charInfo({ feed: [{ ...post('lunch', 1, 'ami'), comments }] }) }
    })
    const lines = feedRecall([ami], "What about Lina's post?").join(' ')
    expect(lines).toMatch(/original.*question.*answer.*follow-up.*response/s)
    expect(lines).not.toMatch(/bystander|future|pending/)
  })

  it('disambiguates names and shares two bounded threads across the cast', () => {
    const characters = {
      ami, lina,
      twin: character({ charId: 'twin', firstName: 'Lina', lastName: 'Moon' }),
      sam: character({ charId: 'sam', firstName: 'Sam' })
    }
    const long = (id: string) => charInfo({ feed: [{
      ...post(id, 2, 'ami'), text: id + ' '.repeat(2) + 'x'.repeat(1500),
      comments: Array.from({ length: 10 }, (_, i) => comment(id + i + 'y'.repeat(300), 'ami'))
    }] })
    useGameStore.setState({
      date: 6, time: 0, chars: Object.keys(characters), characters,
      charInfo: { ami: charInfo(), lina: long('park'), twin: long('moon'), sam: long('third') }
    })
    expect(feedRecall([ami], "Lina's post")).toEqual([])
    const lines = feedRecall([ami, characters.sam], "Lina Park's post, Lina Moon's post and Sam's post")
    expect(lines.join(' ')).toMatch(/park9.*moon9/s)
    expect(lines.join(' ')).not.toContain('third')
    expect(lines.join(' ').length).toBeLessThan(1250)
  })

  it('recalls personal posts without comments, honours dates and avoids repeating recent posts', () => {
    const feed = [
      { ...post('seashell', -4, 'ami'), comments: [] },
      { ...post('beach', 7, 'ami'), comments: [] },
      { ...post('coffee', 9, 'ami'), comments: [] },
      { ...post('dinner', 9, 'ami'), time: 1 as const, comments: [] },
      { ...post('study', 10, 'ami'), comments: [] }
    ]
    useGameStore.setState({
      date: 10, time: 0, chars: ['ami', 'lina'], characters: { ami, lina },
      charInfo: { ami: charInfo({ feed }), lina: charInfo() }
    })
    const ask = (query: string) => feedRecall([ami], query).join(' ')
    for (const [query, subject] of [
      ['Remember your beach picture on the feed?', 'beach'], ['What did you post last Monday?', 'beach'],
      ['What did you post three days ago?', 'beach'], ['Your post yesterday morning?', 'coffee'],
      ['Your post last night?', 'dinner'], ['Your post on January 26?', 'beach'],
      ['Your seashell post?', 'seashell']
    ]) expect(ask(query), query).toContain(subject)
    expect(ask('Your post two days ago?')).toBe('')
    expect(ask('I went to the beach yesterday')).toBe('')
    expect(feedRecall([ami, lina], 'What did you post yesterday?')).toEqual([])
    expect(feedRecall([ami, lina], 'Ami, what did you post yesterday?').join(' ')).toContain('dinner')
    const extra = feedRecall([ami], 'What did you post yesterday?', () =>
      ({ posts: new Set(['dinner']), comments: new Set() })).join(' ')
    expect(extra).toContain('coffee')
    expect(extra).not.toContain('dinner')
  })

  it('matches distinctive comment words without accepting a lone emotion, name or topic', () => {
    useGameStore.setState({
      date: 6, time: 0, chars: ['ami', 'lina'], characters: { ami, lina },
      charInfo: { ami: charInfo(), lina: charInfo({ feed: [
        { ...post('office', 1, 'ami'), comments: [comment('gold star sticker or a headpat', 'ami')] },
        post('newer', 2, 'ami')
      ] }) }
    })
    for (const query of ['What was that gold star sticker remark about?',
      'What did you mean about Lina giving me a headpat?', "Your comment on Lina’s headpat post?"]) {
      expect(feedRecall([ami], query).join(' '), query).toContain('office')
    }
    for (const query of ['Can I have a headpat?', 'Are you jealous?', 'I saw Lina today.']) {
      expect(feedRecall([ami], query)).toEqual([])
    }
  })

  it('takes one visible post per half of a named day unless time or subject narrows it', () => {
    const feed = [
      post('breakfast', 4, 'ami'), post('coffee', 4, 'ami'),
      { ...post('dinner', 4, 'ami'), time: 1 as const }, post('later', 5, 'ami')
    ]
    useGameStore.setState({
      date: 10, time: 0, chars: ['ami', 'lina'], characters: { ami, lina },
      charInfo: { ami: charInfo({ feed }), lina: charInfo({ feed }) }
    })
    for (const owner of ['your', "Lina's"]) {
      const ask = (text: string) => feedRecall([ami], text).join(' ')
      const both = ask('Do you remember ' + owner + ' post on last Friday?')
      expect(both).toMatch(/coffee.*dinner/s)
      expect(both).not.toMatch(/breakfast|later/)
      expect(both.length).toBeLessThanOrEqual(1200)
      const day = ask(owner + ' post last Friday daytime')
      expect(day).toContain('coffee')
      expect(day).not.toContain('dinner')
      const night = ask(owner + ' post last Friday night')
      expect(night).toContain('dinner')
      expect(night).not.toContain('coffee')
      const specific = ask(owner + ' breakfast post last Friday')
      expect(specific).toContain('breakfast')
      expect(specific).not.toMatch(/coffee|dinner/)
      expect(ask(owner + ' museum post last Friday')).toBe('')
    }
  })

  it('distinguishes an about-reader post, a tagged post and a visible feed photo of the reader', () => {
    const feed = [
      postData.with<LegacyBunnyPost>(post('special', 4, 'ami'), { aboutReader: true }),
      postData.with<LegacyBunnyPost>(post('tagged', 5, 'ami'), { tags: ['reader'] }),
      { ...post('beach', 5, 'ami'), photo: { file: 'one.webp', scene: 'waves', companions: ['reader'] } }
    ]
    useGameStore.setState({
      date: 6, time: 0, chars: ['ami', 'lina'], characters: { ami, lina },
      charInfo: { ami: charInfo({ feed }), lina: charInfo({ feed }) }
    })
    const ask = (query: string) => feedRecall([ami], query).join(' ')
    expect(ask('What did you post about me?')).toContain('special')
    expect(ask("Lina's post about me two days ago")).toContain('special')
    expect(ask('What did you post about me yesterday?')).toBe('')
    expect(ask("Lina's post about me yesterday")).toBe('')
    expect(ask('Why did you post that photo of me?')).toContain('waves')
    expect(ask('Remember your beach photo?')).toBe('')
    expect(ask('Remember your beach photo you sent in DMs?')).toBe('')
    expect(ask('Remember your beach photo on the feed?')).toContain('waves')
  })
})
