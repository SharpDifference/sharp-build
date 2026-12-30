import { savedPhoto } from '../src/shared/photoTypes'
import { photoCalls } from './fixtures/photoCalls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Character, Result } from '@shared/types'
import { character, restoreApi, stubApi } from './fixtures'
import photoMod from '../src/shared/modEntries/photo-feature'

/**
 * That the photo feature's *order of events* is what it has to be.
 *
 * `photoHooks.test.ts` proves each core file still calls in. These prove the calls still do what
 * the calling order depends on — the part a sync can break while leaving every hook in place,
 * and the part that has no compiler to answer to.
 *
 * Every rule checked here is one that was broken at some point while this was being ported, and
 * each one failed silently: a post that stood over an empty frame, a trigger that fired on every
 * turn of a scene rather than the first, a second picture post in one slot filed as text under
 * replies written for its picture, and a post lost because the slot moved on before its picture
 * was drawn.
 */

stubApi({ jobs: { onProgress: () => () => {} } })

type ReserveName = (
  playthroughId: string,
  character: Character,
  inSave: readonly string[]
) => Promise<Result<string>>

type GeneratePhoto = (
  playthroughId: string,
  character: Character,
  tier: string,
  photoPrompt: string,
  file: string
) => Promise<Result<string>>

/** A render that never resolves, so a test can see what was filed *before* the picture lands. */
function pendingRender(): { reserve: ReserveName; generate: GeneratePhoto } {
  return {
    reserve: vi.fn<ReserveName>(async () => ({ ok: true, data: 'gwen_bunnyboard_001.png' })),
    generate: vi.fn<GeneratePhoto>(() => new Promise<Result<string>>(() => {}))
  }
}

// Every test imports the stores fresh, which can outrun the default timeout on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  vi.resetModules()
})

afterEach(() => {
  restoreApi()
  vi.restoreAllMocks()
})

type Landed = (playthroughId: string, charId: string, file: string) => Promise<Result<boolean>>

/** Nothing on disk yet: every held post has to be drawn. */
const notLanded = vi.fn<Landed>(async () => ({ ok: true, data: false }))

/** A save write that succeeds, since a post that comes out is saved on its own. */
const saves = { autosave: async () => ({ ok: true as const, data: {} as never }) }

/** The one post the tests hold, and the picture it was written for. */
function heldPost(id = 'p1'): {
  written: { id: string; text: string; date: number; time: 0; likes: number }
  prepared: { shot: { tier: 'everyday'; scene: string }; file: string }
} {
  return {
    written: { id, text: 'hi', date: 0, time: 0, likes: 1 },
    prepared: { shot: { tier: 'everyday', scene: 'on the grass' }, file: `gwen_${id}.png` }
  }
}

/**
 * The mod and its photos switched on, with a renderer that says it is ready — what `canSendPhotos` asks. `on`
 * false is the mod's "Photo generation" option turned off.
 */
async function photosSwitched(on: boolean): Promise<void> {
  const { useSettingsStore } = await import('../src/renderer/stores/settingsStore')
  const { useSetupStore } = await import('../src/renderer/stores/setupStore')
  const { useModsStore } = await import('../src/renderer/stores/modsStore')
  const { setRendererPhotoSwitches } = await import('./fixtures/photoSwitchState')
  // The mod itself is off until switched on; the option is what these tests move.
  useModsStore.setState({ switches: { on: { 'photo-feature': true }, options: {} } })
  setRendererPhotoSwitches({ photos: on })
  useSettingsStore.setState({ settings: { comfyDeferred: false } as never })
  useSetupStore.setState({ status: { comfyReady: true } as never })
}

/** A fresh store with one character in it, and the feature's modules loaded against it. */
async function loaded(): Promise<{
  useGameStore: typeof import('../src/renderer/stores/gameStore').useGameStore
  post: typeof import('../src/renderer/stores/photoPost')
  photoOf: (postId?: string) => Record<string, unknown> | undefined
}> {
  const { useGameStore } = await import('../src/renderer/stores/gameStore')
  const post = await import('../src/renderer/stores/photoPost')
  // The mod plugs into the game's hooks as the app does at boot.
  await import('../src/renderer/mods')
  await photosSwitched(true)
  useGameStore.setState({
    playthroughId: '1', chars: ['c1'],
    characters: { c1: { charId: 'c1', firstName: 'Gwen' } } as never,
    charInfo: {}
  })
  const photoOf = (postId = 'p1'): Record<string, unknown> | undefined =>
    savedPhoto(useGameStore.getState().charInfo.c1?.feed?.find((one) => one.id === postId) ?? {}) as unknown as Record<string, unknown> | undefined
  return { useGameStore, post, photoOf }
}

it('keeps a manual look saved while the first photo rolls an empty look', async () => {
  const { emptyPlayerLook } = await import('../src/shared/photoPlayerLook')
  let stored = emptyPlayerLook()
  stubApi({
    jobs: { onProgress: () => () => {} },
    ...photoCalls({
      playerLook: async () => ({ ok: true, data: stored }),
      savePlayerLook: async (_, look) => {
        stored = look
        return { ok: true, data: undefined }
      }
    })
  })
  await loaded()
  const { loadOrRollPlayerLook, persistPlayerLook } = await import('../src/renderer/stores/photoPortrait')
  const manual = { ...stored, head: 'brown hair' }
  await Promise.all([loadOrRollPlayerLook('1', 'female'), persistPlayerLook('1', manual)])
  expect(stored).toEqual(manual)
})

describe('a post that carries a picture', () => {
  it('reserves nothing for a picture the gate refuses', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate })
    })
    const { post } = await loaded()
    await photosSwitched(false)
    // Photos switched off, so the gate refuses and nothing is prepared.
    expect(await post.preparePostPhoto('c1', 'lying on the grass in a red top')).toBeNull()
    expect(api.reserve).not.toHaveBeenCalled()
  })

  it('is filed held, in the save and off every list, while the picture is being drawn', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate, landed: notLanded })
    })
    const { useGameStore, post, photoOf } = await loaded()
    const { postIsOut } = await import('../src/shared/heldPosts')
    const { contactFeedPosts } = await import('../src/renderer/stores/feedView')
    const { written, prepared } = heldPost()

    useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
    expect(photoOf()).toEqual({
      tier: 'everyday',
      scene: 'on the grass',
      file: 'gwen_p1.png',
      held: true
    })
    const game = useGameStore.getState()
    expect(game.charInfo.c1?.feed?.every(postIsOut)).toBe(false)
    // Even a contact's: the Updates tab lists nothing that is still held.
    game.charInfo.c1!.flags = { gaveContactInfo: true } as never
    expect(contactFeedPosts(['c1'], game.charInfo)).toEqual([])

    post.startHeldPostPhoto()
    // The render is in flight and never settles, so the post is still held.
    await vi.waitFor(() => expect(api.generate).toHaveBeenCalledTimes(1))
    expect(photoOf()?.held).toBe(true)
  })
})

describe('the held render', () => {
  it('fires once, however many turns the scene runs', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate, landed: notLanded })
    })
    const { useGameStore, post } = await loaded()
    const { written, prepared } = heldPost()
    useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))

    // `submitAction` calls this on every turn of a scene, not only the first.
    post.startHeldPostPhoto()
    post.startHeldPostPhoto()
    post.startHeldPostPhoto()
    await vi.waitFor(() => expect(api.generate).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(api.generate).toHaveBeenCalledTimes(1)
  })

  it('draws only the scene post until the player acts, then draws the opening posts in order', async () => {
    // Each render waits for the test to finish it, so the order can be watched.
    const finish: Array<() => void> = []
    const generate = vi.fn<GeneratePhoto>(
      () =>
        new Promise<Result<string>>((resolve) => {
          finish.push(() => resolve({ ok: true, data: 'done' }))
        })
    )
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
      saves
    })
    const { useGameStore, post, photoOf } = await loaded()
    const { playerActs } = await import('../src/renderer/mods/hooks')
    for (const id of ['p1', 'p2', 'scene']) {
      const { written, prepared } = heldPost(id)
      useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
    }

    post.startHeldPostPhoto('scene')
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1))
    expect(generate.mock.calls[0]?.[4]).toBe('gwen_scene.png')
    finish[0]?.()
    await vi.waitFor(() => expect(photoOf('scene')?.outAt).toEqual(expect.any(Number)))
    expect(generate).toHaveBeenCalledTimes(1)
    expect(photoOf('p1')?.held).toBe(true)
    expect(photoOf('p2')?.held).toBe(true)

    playerActs()
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2))
    expect(generate.mock.calls[1]?.[4]).toBe('gwen_p1.png')
    finish[1]?.()
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(3))
    expect(generate.mock.calls[2]?.[4]).toBe('gwen_p2.png')
    expect(photoOf('p1')).toEqual({
      tier: 'everyday',
      scene: 'on the grass',
      file: 'gwen_p1.png',
      outAt: expect.any(Number)
    })
    finish[2]?.()
    await vi.waitFor(() => expect(photoOf('p2')?.held).toBeUndefined())
    expect(generate).toHaveBeenCalledTimes(3)
  })

  it('keeps a post held over a reload or into the next slot, and draws it then', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate, landed: notLanded })
    })
    const first = await loaded()
    const { written, prepared } = heldPost()
    first.useGameStore.getState().appendFeedPost('c1', first.post.holdPostPhoto('c1', written, prepared, () => {}))
    const charInfo = first.useGameStore.getState().charInfo

    // A reload: every module fresh, the save's feed all that is left.
    vi.resetModules()
    const again = await loaded()
    again.useGameStore.setState({ charInfo })
    again.post.startHeldPostPhoto()
    await vi.waitFor(() => expect(api.generate).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.generate).mock.calls[0]?.[4]).toBe('gwen_p1.png')
  })

  it('lets out a post whose picture landed before the save said so, without drawing it', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({
        reserveName: api.reserve,
        generate: api.generate,
        landed: vi.fn<Landed>(async () => ({ ok: true, data: true }))
      }),
      saves
    })
    const { useGameStore, post, photoOf } = await loaded()
    const { written, prepared } = heldPost()
    useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
    post.startHeldPostPhoto()
    await vi.waitFor(() => expect(photoOf()?.held).toBeUndefined())
    expect(api.generate).not.toHaveBeenCalled()
  })

  it('has nothing to fire when no post is held', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate, landed: notLanded })
    })
    const { post } = await loaded()
    post.startHeldPostPhoto()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(api.generate).not.toHaveBeenCalled()
  })
})

describe('photos switched off', () => {
  it('keeps a held post held and undrawn, and draws it once they are back on', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate, landed: notLanded })
    })
    const { useGameStore, post, photoOf } = await loaded()
    const { written, prepared } = heldPost()
    useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))

    await photosSwitched(false)
    post.startHeldPostPhoto()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(api.generate).not.toHaveBeenCalled()
    expect(photoOf()?.held).toBe(true)

    await photosSwitched(true)
    post.startHeldPostPhoto()
    await vi.waitFor(() => expect(api.generate).toHaveBeenCalledTimes(1))
  })

  it('does not reroll a failed picture', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: api.reserve, generate: api.generate, landed: notLanded })
    })
    const { useGameStore, post, photoOf } = await loaded()
    useGameStore.getState().appendFeedPost('c1', {
      ...heldPost().written,
      ...{ photo: { tier: 'everyday', scene: 'on the grass', file: 'gwen_p1.png', failed: true } }
    })
    await photosSwitched(false)
    post.rerollPostPhoto('c1', 'p1')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(api.generate).not.toHaveBeenCalled()
    expect(photoOf()?.failed).toBe(true)
  })
})

describe('a picture that does not come', () => {
  it('lets the post out saying so when the render fails', async () => {
    const generate = vi.fn<GeneratePhoto>(async () => ({
      ok: false,
      error: { code: 'COMFY_OFFLINE', message: 'ComfyUI is not running' }
    }))
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
      saves
    })
    const { useGameStore, post, photoOf } = await loaded()
    const { written, prepared } = heldPost()
    useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
    post.startHeldPostPhoto()
    await vi.waitFor(() => expect(photoOf()?.failed).toBe(true))
    expect(photoOf()?.held).toBeUndefined()
    // The name and the scene stay, so it can be drawn again.
    expect(photoOf()).toMatchObject({ file: 'gwen_p1.png', scene: 'on the grass' })
  })

  it('lets the post out when the render does not answer in time, and fills it in if it lands later', async () => {
    vi.useFakeTimers()
    try {
      let finish: (() => void) | undefined
      const generate = vi.fn<GeneratePhoto>(
        () =>
          new Promise<Result<string>>((resolve) => {
            finish = () => resolve({ ok: true, data: 'done' })
          })
      )
      stubApi({
        jobs: { onProgress: () => () => {} },
        ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
        saves
      })
      const { useGameStore, post, photoOf } = await loaded()
      const { written, prepared } = heldPost()
      useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
      post.startHeldPostPhoto()
      await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1))

      await vi.advanceTimersByTimeAsync(post.RENDER_PATIENCE_MS - 1000)
      expect(photoOf()?.held).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(photoOf()?.failed).toBe(true)
      const outAt = photoOf()?.outAt
      expect(outAt).toBeTypeOf('number')

      finish?.()
      await vi.waitFor(() => expect(photoOf()?.failed).toBeUndefined())
      expect(photoOf()).toEqual({ tier: 'everyday', scene: 'on the grass', file: 'gwen_p1.png', outAt })
    } finally {
      vi.useRealTimers()
    }
  })

  it('draws a failed picture again on a reroll, under the same name', async () => {
    let fail = true
    const generate = vi.fn<GeneratePhoto>(async () =>
      fail
        ? { ok: false, error: { code: 'COMFY_OFFLINE', message: 'down' } }
        : { ok: true, data: 'done' }
    )
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
      saves
    })
    const { useGameStore, post, photoOf } = await loaded()
    const { written, prepared } = heldPost()
    useGameStore.getState().appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
    post.startHeldPostPhoto()
    await vi.waitFor(() => expect(photoOf()?.failed).toBe(true))

    fail = false
    post.rerollPostPhoto('c1', 'p1')
    // The frame waits while it draws.
    expect(photoOf()?.pending).toBe(true)
    await vi.waitFor(() => expect(photoOf()?.pending).toBeUndefined())
    expect(photoOf()).toEqual({ tier: 'everyday', scene: 'on the grass', file: 'gwen_p1.png' })
    expect(generate).toHaveBeenCalledTimes(2)
    expect(generate.mock.calls[1]?.[4]).toBe('gwen_p1.png')
  })
})

describe('a picture on a text that does not come', () => {
  /** A thread with one text from her, carrying a picture in whatever state the test gives it. */
  async function thread(photo?: Record<string, unknown>): Promise<{
    turn: typeof import('../src/renderer/stores/photoTurn')
    photoOf: () => Record<string, unknown> | undefined
  }> {
    const { useGameStore } = await import('../src/renderer/stores/gameStore')
    const turn = await import('../src/renderer/stores/photoTurn')
    await photosSwitched(true)
    useGameStore.setState({
      playthroughId: '1', chars: ['c1'],
      characters: { c1: { charId: 'c1', firstName: 'Gwen' } } as never,
      bunnyboard: {
        ...useGameStore.getState().bunnyboard,
        conversations: {
          c1: {
            charId: 'c1',
            unread: 0,
            summary: null,
            messages: [{ id: 'm1', sender: 'contact', text: 'look', photo }]
          }
        }
      } as never
    })
    const photoOf = (): Record<string, unknown> | undefined =>
      savedPhoto(useGameStore.getState().bunnyboard.conversations.c1?.messages[0] ?? {}) as unknown as
        | Record<string, unknown>
        | undefined
    return { turn, photoOf }
  }

  const failed = {
    tier: 'everyday',
    scene: 'on the grass',
    file: 'gwen_chat_001.png',
    failed: true
  }

  it.each(['aftermath', 'reply', 'reach-out'])('keeps opening posts held during a DM photo (%s)', async kind => {
    const generate = vi.fn<GeneratePhoto>(async () => ({ ok: true, data: 'done' }))
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: async () => ({ ok: true, data: 'dm.png' }), generate, landed: notLanded }),
      saves
    })
    const { useGameStore, post, photoOf: opening } = await loaded()
    const { turn, photoOf } = await thread(kind === 'aftermath' ? {
      tier: 'everyday', scene: 'on the grass', file: 'dm.png', pending: true,
      sceneShot: { engine: 'anima', framing: 'her', people: [{ key: 'c1', description: 'She smiles.' }] }
    } : undefined)
    useGameStore.setState({
      bunnybotThrough: 99,
      charInfo: { c1: { flags: { gaveContactInfo: true }, memories: [] } } as never
    })
    const game = useGameStore.getState()
    for (const id of ['p1', 'p2']) {
      const { written, prepared } = heldPost(id)
      game.appendFeedPost('c1', post.holdPostPhoto('c1', written, prepared, () => {}))
    }

    const { afterDmReply, afterReachOut } = await import('../src/renderer/mods/hooks')
    const contact = { charId: 'c1', character: game.characters.c1 }
    const reply = { messages: ['look'], sendPhoto: true, photoPrompt: 'me at the library' }
    if (kind === 'aftermath') turn.drawMessagePhoto('c1', 'm1')
    else if (kind === 'reach-out') afterReachOut({ ...contact, reply })
    else afterDmReply({ ...contact, reply })
    await vi.waitFor(() => expect(photoOf()).toMatchObject({ file: 'dm.png' }))
    await turn.messagePhotoRender('1', 'm1')
    expect(photoOf()?.pending).toBeUndefined()
    expect(generate.mock.calls.map(call => call[4])).toEqual(['dm.png'])
    expect(opening('p1')?.held).toBe(true)
    expect(opening('p2')?.held).toBe(true)
  })

  it('draws it again on a reroll, under the same name, and fills the bubble in', async () => {
    const generate = vi.fn<GeneratePhoto>(async () => ({ ok: true, data: 'done' }))
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
      saves
    })
    const { turn, photoOf } = await thread(failed)
    turn.rerollMessagePhoto('c1', 'm1')
    // The bubble waits while it draws.
    expect(photoOf()?.pending).toBe(true)
    await vi.waitFor(() => expect(photoOf()?.pending).toBeUndefined())
    expect(photoOf()).toEqual({
      tier: 'everyday',
      scene: 'on the grass',
      file: 'gwen_chat_001.png'
    })
    expect(generate.mock.calls[0]?.[4]).toBe('gwen_chat_001.png')
  })

  it('says so again when the reroll fails too', async () => {
    const generate = vi.fn<GeneratePhoto>(async () => ({
      ok: false,
      error: { code: 'COMFY_OFFLINE', message: 'down' }
    }))
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
      saves
    })
    const { turn, photoOf } = await thread(failed)
    turn.rerollMessagePhoto('c1', 'm1')
    await vi.waitFor(() => expect(photoOf()?.failed).toBe(true))
    expect(photoOf()?.pending).toBeUndefined()
  })

  it('gives up waiting in time, and fills the bubble in if the picture lands later', async () => {
    vi.useFakeTimers()
    try {
      let finish: (() => void) | undefined
      const generate = vi.fn<GeneratePhoto>(
        () =>
          new Promise<Result<string>>((resolve) => {
            finish = () => resolve({ ok: true, data: 'done' })
          })
      )
      stubApi({
        jobs: { onProgress: () => () => {} },
        ...photoCalls({ reserveName: vi.fn<ReserveName>(), generate, landed: notLanded }),
        saves
      })
      const { turn, photoOf } = await thread(failed)
      const { RENDER_PATIENCE_MS } = await import('../src/renderer/stores/photoPost')
      turn.rerollMessagePhoto('c1', 'm1')
      await vi.advanceTimersByTimeAsync(RENDER_PATIENCE_MS - 1000)
      expect(photoOf()?.pending).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(photoOf()?.failed).toBe(true)

      finish?.()
      await vi.waitFor(() => expect(photoOf()?.failed).toBeUndefined())
      expect(photoOf()).toEqual({
        tier: 'everyday',
        scene: 'on the grass',
        file: 'gwen_chat_001.png'
      })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("BunnyBot's photo tip", () => {
  it('comes with her first picture, and never again', async () => {
    const api = pendingRender()
    stubApi({
      jobs: { onProgress: () => () => {} },
      ...photoCalls({
        reserveName: vi.fn<ReserveName>(async () => ({ ok: true, data: 'gwen_chat_001.png' })),
        generate: api.generate,
        landed: notLanded
      }),
      saves
    })
    const { useGameStore } = await import('../src/renderer/stores/gameStore')
    const { sendPhoto } = await import('../src/renderer/stores/photoTurn')
    const { BUNNYBOT_CHAT_ID } = await import('../src/renderer/prompts/bunnybot')
    await photosSwitched(true)
    const gwen = { charId: 'c1', firstName: 'Gwen' } as never
    useGameStore.setState({
      bunnybotThrough: 99,
      playthroughId: '1', chars: ['c1'],
      characters: { c1: gwen },
      charInfo: { c1: { flags: { gaveContactInfo: true }, memories: [] } } as never,
      bunnyboard: {
        ...useGameStore.getState().bunnyboard,
        conversations: {
          c1: {
            charId: 'c1',
            unread: 0,
            summary: null,
            messages: [{ id: 'm1', sender: 'contact', text: 'look' }]
          }
        }
      } as never
    })
    const tips = (): number =>
      useGameStore.getState().bunnyboard.conversations[BUNNYBOT_CHAT_ID]?.messages.length ?? 0

    await sendPhoto('c1', gwen, { sendPhoto: true, photoPrompt: 'me at the library' } as never)
    const told = tips()
    expect(told).toBeGreaterThan(0)
    expect(
      useGameStore
        .getState()
        .bunnyboard.conversations[BUNNYBOT_CHAT_ID]?.messages.some((m) => m.text.includes('gwen'))
    ).toBe(true)

    // A second text from her, and a second picture: nothing more from BunnyBot.
    const chat = useGameStore.getState().bunnyboard.conversations.c1!
    useGameStore.setState({
      bunnyboard: {
        ...useGameStore.getState().bunnyboard,
        conversations: {
          ...useGameStore.getState().bunnyboard.conversations,
          c1: {
            ...chat,
            messages: [...chat.messages, { id: 'm2', sender: 'contact', text: 'again' } as never]
          }
        }
      }
    })
    await sendPhoto('c1', gwen, { sendPhoto: true, photoPrompt: 'me at the cafe' } as never)
    expect(tips()).toBe(told)
  })
})

describe("BunnyBot's feed photo tip", () => {
  it('comes with the first picture post on the tab, whoever posted it, and never again', async () => {
    stubApi({ jobs: { onProgress: () => () => {} } })
    const { useGameStore } = await import('../src/renderer/stores/gameStore')
    const { tellAboutFeedPhotos } = await import('../src/renderer/stores/photoTipDelivery')
    const { BUNNYBOT_CHAT_ID } = await import('../src/renderer/prompts/bunnybot')
    const thread = (): string[] =>
      (useGameStore.getState().bunnyboard.conversations[BUNNYBOT_CHAT_ID]?.messages ?? []).map(
        (message) => message.text
      )

    useGameStore.setState({
      playthroughId: '1', chars: ['c1', 'c2'],
      characters: { c1: { firstName: 'Mini' }, c2: { firstName: 'April' } } as never,
      bunnybotThrough: 0
    })
    // Before BunnyBot has introduced himself: nothing yet.
    tellAboutFeedPhotos('c1')
    expect(thread()).toEqual([])

    useGameStore.setState({ bunnybotThrough: 99 })
    tellAboutFeedPhotos('c1')
    const told = thread()
    expect(told.some((text) => text.includes('mini posted a pic'))).toBe(true)
    tellAboutFeedPhotos('c2')
    expect(thread()).toEqual(told)
  })
})

describe('what the crowd said', () => {
  it('files a post without the named replies written before Bunnyfeeds was switched off', async () => {
    stubApi({ jobs: { onProgress: () => () => {} } })
    const { useGameStore } = await loaded()
    const { fileLatePost } = await import('../src/renderer/stores/loop/feed')
    const { ownsPostComments } = await import('@vx/modkit/renderer')
    expect(ownsPostComments('photo-feature')).toBe(true)
    useGameStore.setState({ charKeyToId: { gwen: 'c1' } })
    const reply = { char: 'gwen', text: 'hi', comments: [{ from: 'amy', text: 'hey' }] }
    await fileLatePost(reply)
    const posts = useGameStore.getState().charInfo.c1.feed
    expect(posts).toMatchObject([{ text: 'hi' }])
    expect(posts?.[0].comments ?? []).toEqual([])
  })

  it('keeps nothing where the model wrote nothing, whatever the roll', async () => {
    stubApi({ jobs: { onProgress: () => () => {} } })
    const { useGameStore } = await import('../src/renderer/stores/gameStore')
    const { rollComments } = await import('../src/renderer/stores/photoComments')
    useGameStore.setState({ npcRelationships: {}, chars: [] } as never)
    expect(rollComments('c1', undefined)).toEqual([])
    expect(rollComments('c1', ['  ', ''])).toEqual([])
  })

  it('never keeps more replies than the model actually wrote', async () => {
    stubApi({ jobs: { onProgress: () => () => {} } })
    const { useGameStore } = await import('../src/renderer/stores/gameStore')
    const { rollComments } = await import('../src/renderer/stores/photoComments')
    // A girl with many friends rolls a high count; only two lines came back.
    useGameStore.setState({
      npcRelationships: {},
      chars: [],
      date: 0,
      time: 0
    } as never)
    const said = rollComments('c1', ['first', 'second'])
    expect(said.length).toBeLessThanOrEqual(2)
    for (const one of said) {
      expect(one.handle).toBeTruthy()
      expect(one.emoji).toBeTruthy()
    }
  })
})


/** The registered Photo field and creation hook, using the same kit host as the editor. */
async function bodyHooks() {
  stubApi({ jobs: { onProgress: () => () => {} } })
  await import('../src/renderer/modEntries/photo-feature')
  const hooks = await import('@vx/modkit/host/renderer')
  hooks.setHookRules({ isOn: (id) => id === 'photo-feature', order: () => 0 })
  return hooks
}

describe('a character body in Photo’s record slice', () => {
  it('moves an editor save out of legacy body and keeps another mod’s slice', async () => {
    const hooks = await bodyHooks()
    const { bodyOf } = await import('../src/shared/characterBody')
    const { PHOTO_BODY_FIELD } = await import('../src/renderer/views/bodyFields')
    const old = { ...character(), body: { build: 'petite', buttocks: 'huge_ass' },
      ex: { other: { v: '2.0.0', data: { kept: true } } } }
    const before = structuredClone(old)
    expect(PHOTO_BODY_FIELD.read(old)).toEqual({ build: 'petite' })
    expect(PHOTO_BODY_FIELD.read({ ...old, ex: { ...old.ex,
      'photo-feature': { v: '1.6.0', data: { build: 'curvy' } }
    } })).toEqual({ build: 'curvy' })
    const field = hooks.editorFields().find((entry) => entry.modId === 'photo-feature')!.field
    const value = field.read(old)
    const saved = JSON.parse(JSON.stringify({ ...old, ...hooks.editorWrites(old, () => value) }))
    expect(saved).not.toHaveProperty('body')
    expect(saved.ex['photo-feature']).toEqual({ v: photoMod.version, data: { build: 'petite' } })
    expect(saved.ex.other).toEqual(old.ex.other)
    expect(bodyOf(saved)).toEqual({ build: 'petite' })
    expect(old).toEqual(before)
  })

  it('writes a cleared body without allowing the stale legacy key to return', async () => {
    const hooks = await bodyHooks()
    const { bodyOf } = await import('../src/shared/characterBody')
    const old = { ...character(), body: { build: 'curvy' } }
    const writes = hooks.editorWrites(old, () => ({}))
    const saved = JSON.parse(JSON.stringify({ ...old, ...writes }))
    expect(saved).not.toHaveProperty('body')
    expect(saved.ex['photo-feature'].data).toEqual({})
    expect(bodyOf({ ...old, ...writes })).toEqual({})
  })

  it('puts a generated character body in the slot instead of at the top level', async () => {
    const hooks = await bodyHooks()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const written = JSON.parse(JSON.stringify(hooks.characterFromDraft(
      { body: { build: ['toned'] } }, { baseAppearance: ['big_breasts'] }, {}
    )))
    expect(written).not.toHaveProperty('body')
    expect(written.ex['photo-feature']).toMatchObject({
      v: photoMod.version, data: { build: 'toned', breasts: 'large_breasts' }
    })
  })
})
