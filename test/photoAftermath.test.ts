import { describe, expect, it } from 'vitest'
import { withAftermathTags } from '../src/shared/photoPrompt'
import {
  aftermathActPartners, aftermathCandidates, aftermathDue, aftermathFramings, aftermathPhotoRequest, aftermathTiming, checkAftermathPhoto, type AftermathPhotoCall
} from '../src/shared/photoAftermath'
import { emptyPlayerLook } from '../src/shared/photoPlayerLook'
import { scenePhotoReader, type ScenePhotoShot } from '../src/shared/photoScene'
import { normalizePhoto } from '../src/shared/photoTypes'

const lina = { firstName: 'Lina', gender: 'female', look: [], clothes: [] } as const
const call: AftermathPhotoCall = {
  engine: 'anima',
  limit: 4,
  summary: 'Minato spent the night at Lina\'s.',
  candidates: { lina },
  senders: ['lina'],
  sexRecorded: false,
  reader: { names: ['the reader', 'Minato'], gender: 'male' },
  readerDrawn: true,
  framings: aftermathFramings(4, true),
  ceiling: 'explicit'
}
const answer = (over: Record<string, unknown> = {}) => ({
  photo: true, sender: 'lina', texts: ['last night 🥺', ' ', 'come back soon'], framing: 'her',
  tier: 'suggestive', moment: 'Lying in bed in an oversized shirt, morning light through the curtains.', ...over
})

describe('checking an aftermath photo', () => {
  it('keeps a known sender and her texts, and refuses an unknown one', () => {
    expect(checkAftermathPhoto(answer(), call)).toMatchObject({ sender: 'lina', texts: ['last night 🥺', 'come back soon'] })
    expect(checkAftermathPhoto(answer({ sender: 'roxy' }), { ...call, candidates: { lina, roxy: lina } })).toBeNull()
    expect(checkAftermathPhoto({ photo: false }, call)).toBeNull()
  })

  it('refuses a tier above the ceiling, said or described', () => {
    const suggestive = { ...call, ceiling: 'suggestive' as const }
    expect(checkAftermathPhoto(answer({ tier: 'explicit' }), suggestive)).toBeNull()
    expect(checkAftermathPhoto(answer({ moment: 'Lying naked in bed, morning light.' }), suggestive)).toBeNull()
    expect(checkAftermathPhoto(answer({ moment: 'Lying naked in bed, morning light.' }), call)?.tier).toBe('explicit')
    // His bare chest is not hers: the two of them under the sheets stay suggestive.
    const pair = answer({ framing: 'together', moment: 'Tangled under the sheets, her head on his bare chest, her bare shoulders showing.' })
    expect(checkAftermathPhoto(pair, suggestive)?.tier).toBe('suggestive')
    expect(checkAftermathPhoto(answer({ framing: 'together', moment: 'Under the sheets, her bare chest against his.' }), suggestive)).toBeNull()
  })

  it('offers only the framings the engine and the reader can draw', () => {
    expect(aftermathFramings(1, true)).toEqual(['her', 'pov'])
    expect(aftermathFramings(2, true)).toEqual(['her', 'pov', 'together'])
    expect(aftermathFramings(4, true)).toEqual(['her', 'pov', 'together'])
    expect(aftermathFramings(4, false)).toEqual(['her', 'pov'])
    const unseen = { ...call, readerDrawn: false, framings: aftermathFramings(1, false) }
    expect(checkAftermathPhoto(answer({ framing: 'together' }), unseen)).toBeNull()
    expect(checkAftermathPhoto(answer({ framing: 'pov' }), unseen)?.framing).toBe('pov')
  })

  it('keeps the sender, the reader for the two of them and at most two other candidates', () => {
    const many = { ...call, candidates: { lina, roxy: lina, mia: lina, kai: lina } }
    const person = (key: string, position = '') => ({ key, action: 'She lies back.', position, looking_at: 'the viewer' })
    const people = (...keys: string[]) => checkAftermathPhoto(
      answer({ framing: 'together', people: keys.map(key => person(key)) }), many)?.people?.map(one => one.key)
    expect(people('lina', 'reader', 'roxy', 'stranger')).toEqual(['lina', 'reader', 'roxy'])
    expect(people('lina', 'reader', 'roxy', 'mia')).toEqual(['lina', 'reader', 'roxy', 'mia'])
    // Four characters is one too many, and the photo is drawn from its moment instead.
    expect(checkAftermathPhoto(answer({ people: ['lina', 'roxy', 'mia', 'kai'].map(key => person(key)) }), many)?.people).toBeUndefined()
    expect(people('roxy', 'reader')).toBeUndefined()
    expect(people('lina')).toBeUndefined()
    const solo = { ...many, limit: 1, framings: aftermathFramings(1, true) }
    const tooMany = answer({ people: [person('lina'), person('roxy')] })
    expect(checkAftermathPhoto(tooMany, solo)?.people).toBeUndefined()
    const stacked = checkAftermathPhoto(answer({ framing: 'together', people: [person('lina', 'On top'), person('reader', 'underneath')] }), many)
    expect(stacked?.people?.map(one => one.position)).toEqual(['on top', 'underneath'])
    // A place said in the prompt's own words is the place it opens with.
    const selfie = checkAftermathPhoto(answer({ people: [person('lina', 'in front, close to the viewer'), person('roxy', 'behind')] }), many)
    expect(selfie?.people?.map(one => one.position)).toEqual(['in front', 'behind'])
    const sdxl = { ...many, engine: 'sdxl' as const, limit: 2 }
    expect(checkAftermathPhoto(answer({ framing: 'together', people: [person('lina'), person('reader'), person('roxy')] }), sdxl)?.people)
      .toBeUndefined()
  })

  it('loads a saved aftermath photo, a bare reader included', () => {
    const look = { ...emptyPlayerLook(), head: 'black_hair', upperBody: 'grey hoodie', nudeBody: 'male_pubic_hair' }
    const her: ScenePhotoShot = {
      engine: 'sdxl', framing: 'pov', people: [{ key: 'lina', description: 'Lying back in bed.' }]
    }
    const together: ScenePhotoShot = {
      engine: 'anima', framing: 'together',
      people: [{ key: 'lina', description: 'Tangled in the sheets.' }, { key: 'reader', description: 'Tangled in the sheets.' }],
      reader: scenePhotoReader('Minato', 'male', look, 'anima', undefined, true)
    }
    for (const sceneShot of [her, together]) {
      expect(normalizePhoto({ tier: 'explicit', scene: 'x', file: 'a.webp', sceneShot }, {})?.sceneShot).toEqual(sceneShot)
    }
    expect(together.reader?.look.nudeBody).toBe('male_pubic_hair')
  })
})

describe('when an aftermath photo is asked for', () => {
  const cast = [
    { charId: 'a', charKey: 'lina_park', partner: false },
    { charId: 'b', charKey: 'roxy_hale', partner: true }
  ]

  it('asks the cast a sex act names, at any hour', () => {
    const acts = [{ kind: 'kiss', chars: ['roxy_hale'] }, { kind: 'sex', chars: ['lina_park', 'kai_mori'] }]
    expect(aftermathActPartners(acts, cast)).toEqual(['a'])
    expect(aftermathCandidates({ acts, cast, night: false })).toEqual(['a'])
  })

  it('leaves a night with a partner to the summary, and asks nobody otherwise', () => {
    expect(aftermathCandidates({ acts: [], cast, night: true })).toEqual(['b'])
    expect(aftermathCandidates({ acts: undefined, cast, night: false })).toEqual([])
    expect(aftermathCandidates({ acts: [], cast: [cast[0]], night: true })).toEqual([])
  })
})

it('sends an aftermath only in the slot right after its scene', () => {
  expect(aftermathDue(3, 1)).toEqual({ date: 4, time: 0 })
  expect(aftermathDue(4, 0)).toEqual({ date: 4, time: 1 })
  // A held late night leaves the clock on the scene's own slot: the aftermath waits for its morning.
  expect(aftermathTiming({ date: 3, time: 1 }, { date: 3, time: 1 })).toBe('early')
  expect(aftermathTiming({ date: 3, time: 1 }, { date: 4, time: 0 })).toBe('due')
  expect(aftermathTiming({ date: 3, time: 1 }, { date: 4, time: 1 })).toBe('late')
})

it('keeps heads apart and offers POV for SDXL pairs only', () => {
  const pair = { ...call, engine: 'sdxl' as const, limit: 2 }
  const { system } = aftermathPhotoRequest(pair)
  expect(system).toContain('one in each half')
  expect(system).toContain('prefer "pov"')
  expect(system).not.toContain('side by side')
  expect(aftermathPhotoRequest(call).system).not.toContain('one in each half')
  expect(aftermathPhotoRequest({
    ...pair, readerDrawn: false, framings: aftermathFramings(2, false)
  }).system).not.toContain('one in each half')
})

it('keeps the sender in focus for SDXL POV even with group photos off', () => {
  const single = { ...call, engine: 'sdxl' as const, limit: 1, readerDrawn: false, framings: aftermathFramings(1, false) }
  expect(aftermathPhotoRequest(single).system).toContain('List only the sender')
  expect(aftermathPhotoRequest(call).system).not.toContain('List only the sender')
  const shot: ScenePhotoShot = { engine: 'sdxl', framing: 'pov', people: [{ key: 'lina', description: 'Waving.' }] }
  const base = { positive: '1girl, solo, waving', negative: 'lowres' }
  expect(withAftermathTags(base, shot, 'everyday')).toEqual({ positive: '1girl, solo_focus, waving, pov', negative: 'lowres' })
  expect(withAftermathTags(base, { ...shot, framing: 'her' }, 'everyday')).toEqual(base)
  expect(withAftermathTags(base, { ...shot, engine: 'anima' }, 'everyday').positive).toBe('1girl, solo, waving, pov')
})

describe('SDXL aftermath composition', () => {
  const sdxl = { ...call, engine: 'sdxl' as const, limit: 2 }
  const shot: ScenePhotoShot = {
    engine: 'sdxl', framing: 'pov', preset: 'cowgirl', people: [{ key: 'lina', description: 'She smiles.' }]
  }
  const base = {
    positive: 'quality, solo, depth_of_field,\n\n1girl, glasses,\n\nA solo performance, solo, blush, cowboy_shot',
    negative: 'lowres, 1boy, multiple_boys, 2girls, bad_hands'
  }

  it('removes both sources of solo without rewriting the caption or the crop', () => {
    const built = withAftermathTags(base, shot, 'explicit')
    expect(built.positive).toBe('quality, solo_focus, depth_of_field,\n\n1girl, glasses,\n\nA solo performance, blush, cowboy_shot, cowgirl_position, straddling, pov')
    expect(built.negative).toBe('lowres, multiple_boys, 2girls, bad_hands')
    expect(withAftermathTags(base, { ...shot, preset: undefined }, 'explicit').positive).not.toContain('cowgirl_position')
    expect(withAftermathTags(base, shot, 'suggestive').negative).toBe(base.negative)
    expect(withAftermathTags(base, shot, 'suggestive').positive).not.toContain('cowgirl_position')
  })

  it('only requests and accepts presets for eligible SDXL shots', () => {
    const raw = answer({ framing: 'pov', tier: 'explicit', preset: 'cowgirl' })
    expect(checkAftermathPhoto(raw, sdxl)?.preset).toBe('cowgirl')
    expect(checkAftermathPhoto(raw, call)?.preset).toBeUndefined()
    for (const preset of ['none', undefined, 'unknown', 'constructor']) {
      expect(checkAftermathPhoto({ ...raw, preset }, sdxl)?.preset).toBeUndefined()
    }
    expect(checkAftermathPhoto({ ...raw, framing: 'her' }, sdxl)?.preset).toBeUndefined()
    expect(aftermathPhotoRequest(sdxl).schema).toHaveProperty('schema.properties.preset')
    for (const config of [call, { ...sdxl, ceiling: 'suggestive' as const }]) {
      expect(aftermathPhotoRequest(config).schema).not.toHaveProperty('schema.properties.preset')
    }
  })

  it('preserves the preset on load and leaves regional identity prompts alone', () => {
    const saved = normalizePhoto({ tier: 'explicit', scene: 'x', file: 'a.webp', sceneShot: shot }, {})?.sceneShot
    expect(saved?.preset).toBe('cowgirl')
    const pair = { scene: 'Room', left: 'left', right: 'right', negative: '1boy' }
    expect(withAftermathTags(pair, { ...shot, framing: 'together' }, 'explicit')).toEqual({
      ...pair, scene: 'Room, cowgirl_position, straddling'
    })
  })
})
