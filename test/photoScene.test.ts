import { describe, expect, it } from 'vitest'
import { sceneOutfitMemory, sceneOutfits, checkScenePhoto, checkSceneText, sceneCallByCharKey, sceneDressed, scenePostFormat, scenePhotoReader, sceneReaderPerson, type ScenePhotoCall, type ScenePhotoShot } from '../src/shared/photoScene'
import { buildAnimaPhotoPrompt, buildDuoPhotoPrompt, buildPhotoPrompt, duoOrder, sceneDuoParts, scenePhotoText, sceneShotTags, sceneWardrobeTexts } from '../src/shared/photoPrompt'
import { character } from './fixtures'
import { emptyPlayerLook, parsePlayerLook, rerollPlayerLook, SCENE_LOOK_FIELDS } from '../src/shared/photoPlayerLook'
import { normalizePhoto } from '../src/shared/photoTypes'
import { photoWardrobe } from '../src/shared/photoWardrobe'

const person = { firstName: 'Alex', gender: 'female', look: [], clothes: [] } as const
const anima: ScenePhotoCall = {
  engine: 'anima', plan: { poster: 'a', candidates: ['b', 'c', 'd', 'e'], limit: 4, format: 'photo', aboutReader: false }, summary: 'Alex played pool.', cooldown: [],
  roster: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(key => [key, person]))
}
const candidate = (...keys: string[]) => ({
  photo: true, shot: 'candid', caption: 'what a night',
  place: 'the pool hall', frame: 'waist up', main_key: '', main_doing: '',
  people: keys.map(key => ({ key, action: 'She lines up a shot.', position: '', holding: '', looking_at: '' }))
})

describe('outfits for the scene post', () => {
  it('uses everyday clothes for a swim sprite above the feed limit', () => {
    const girl = character({ charId: 'a', outfit: ['blazer'], swimOutfit: ['red_swimsuit'] })
    const shot: ScenePhotoShot = { engine: 'sdxl', poster: 'a', place: 'Beach', frame: 'full body', shot: 'candid',
      people: [{ key: 'a', description: 'She smiles', outfit: 'swim' }] }
    expect(sceneDressed(girl, shot, 'everyday').sceneSet).toEqual(girl.outfit)
    expect(sceneDressed(girl, shot, 'suggestive').sceneSet).toEqual(girl.swimOutfit)
  })

  it('reads only built-in sets with a valid emotion and keeps the last sprite per key', () => {
    const outfits = sceneOutfits({ lines: [
      { actions: ['sprite:a,happy_swim', 'sprite:b,happy_cozy', 'sprite:c,angry'] },
      { actions: ['sprite:a,embarrassed_pe', 'sprite:d,invalid_swim', 'sprite:e,happy_unknown', 'hide:a'] }
    ] })
    expect(Object.fromEntries(outfits)).toEqual({
      a: 'pe', b: 'everyday', c: 'everyday', d: 'everyday', e: 'everyday'
    })
  })

  it('keeps the last clothed sprite across replies until the scene closes', () => {
    const memory = sceneOutfitMemory()
    const run = {}
    memory.remember(run, { lines: [{ actions: ['sprite:a,happy_swim'] }] })
    memory.remember(run, { lines: [{ actions: ['sprite:a,aroused_nude'] }] })
    expect(memory.take(run).get('a')).toBe('swim')
    memory.remember(run, { lines: [{ actions: ['sprite:a,happy_nude'] }] })
    expect(memory.take(run).has('a')).toBe(false)
  })
})

describe('checking an after-scene photo', () => {
  it('keeps a post about the reader without them only when its caption tags them', () => {
    const about = { ...anima, plan: { ...anima.plan, aboutReader: true } }
    expect(checkScenePhoto(candidate('a', 'b'), about)).toBeNull()
    expect(checkScenePhoto({ ...candidate('a', 'b'), caption: 'pool with @reader' }, about)?.caption).toBe('pool with @reader')
  })

  it('keeps only the reader mention when the picture already tags the reader', () => {
    const call = {
      ...anima, plan: { ...anima.plan, candidates: ['reader'], aboutReader: true },
      roster: { ...anima.roster, reader: { ...person, reader: true as const, handle: '@nick' } }
    }
    const photo = candidate('a', 'reader')
    for (const mention of ['@reader', '@nick']) {
      const caption = `Thanks, ${mention}! @alex and @nick.lee came too.`
      expect(checkScenePhoto({ ...photo, caption }, call)?.caption)
        .toBe('Thanks, @reader! alex and nick.lee came too.')
    }
    expect(checkScenePhoto(photo, call)?.caption).toBe(photo.caption)
  })

  it('keeps the engine’s poster and drops names outside the plan', () => {
    const call = { ...anima, plan: { ...anima.plan, poster: 'b', candidates: ['a'] } }
    const answer = checkScenePhoto({ ...candidate('a', 'unknown', 'a', 'b', 'c'), poster: 'reader' }, call)
    expect(answer?.shot.people.map(person => person.key)).toEqual(['a', 'b'])
    expect(answer).toMatchObject({ poster: 'b', caption: 'what a night' })
    expect(checkScenePhoto(candidate('a', 'c'), call)).toBeNull()
  })

  it('refuses a group over the engine limit, without ppm or on cooldown', () => {
    expect(checkScenePhoto(candidate('a', 'b', 'c', 'd', 'e'), anima)).toBeNull()
    expect(checkScenePhoto(candidate('a', 'b'), { ...anima, engine: 'sdxl', plan: { ...anima.plan, limit: 1 } })).toBeNull()
    expect(checkScenePhoto(candidate('a', 'b'), { ...anima, cooldown: [['b', 'a']] })).toBeNull()
    expect(checkScenePhoto(candidate('a', 'b'), { ...anima, cooldown: [['a', 'b', 'c']] })).not.toBeNull()
    expect(checkScenePhoto(candidate('a', 'b'), { ...anima, engine: 'sdxl', plan: { ...anima.plan, limit: 2 } })).not.toBeNull()
    expect(checkScenePhoto({ photo: false }, anima)).toBeNull()
  })

  it('takes a picture of the others without the poster, at most three on Anima and two on SDXL', () => {
    const call = { ...anima, plan: { ...anima.plan, poster: 'e', candidates: ['a', 'b', 'c', 'd'] } }
    const byPoster = (...keys: string[]) => ({ ...candidate(...keys), shot: 'by_poster' })
    expect(checkScenePhoto(byPoster('a', 'b', 'c'), call)?.shot).toMatchObject({ shot: 'by_poster', poster: 'e' })
    expect(checkScenePhoto(byPoster('a', 'b', 'c', 'd'), call)).toBeNull()
    expect(checkScenePhoto(byPoster('a', 'b'), { ...call, engine: 'sdxl', plan: { ...call.plan, limit: 2 } })).not.toBeNull()
    expect(checkScenePhoto(byPoster('e', 'a'), call)?.shot.people.map(one => one.key)).toEqual(['a'])
    expect(checkScenePhoto(candidate('a', 'b'), call)).toBeNull()
  })

  it('keeps shot, poster, people, frame and places through a save, and drops what is broken', () => {
    const placed = {
      ...candidate('a', 'b', 'c'), shot: 'selfie', poster: 'a', main_key: 'b', main_doing: 'taking a shot',
      people: candidate('a', 'b', 'c').people.map((one, index) => ({
        ...one, position: ['In front', 'behind', 'behind'][index], holding: index === 1 ? 'a pool cue' : '', looking_at: 'the viewer'
      }))
    }
    const shot = checkScenePhoto(placed, anima)?.shot
    expect(shot).toMatchObject({ shot: 'selfie', poster: 'a', frame: 'waist up', focus: { key: 'b', doing: 'taking a shot' } })
    expect(shot?.people.map(one => [one.position, one.holding, one.lookingAt])).toEqual([
      ['in front', undefined, 'the viewer'], ['behind', 'a pool cue', 'the viewer'], ['behind', undefined, 'the viewer']
    ])
    expect(normalizePhoto({ tier: 'everyday', sceneShot: shot }, {})).toEqual({ tier: 'everyday', sceneShot: shot })

    // A PE class's photo keeps it through a save and dresses its characters in their PE kit.
    const pe = { ...shot!, classOutfit: 'pe' as const }
    expect(normalizePhoto({ tier: 'everyday', sceneShot: pe }, {})?.sceneShot?.classOutfit).toBe('pe')
    expect(normalizePhoto({ tier: 'everyday', sceneShot: { ...shot!, classOutfit: 'swim' } }, {})?.sceneShot).not.toHaveProperty('classOutfit')
    const kit = { charId: 'a', outfit: ['blazer'], peOutfit: ['gym shorts'], swimOutfit: ['bikini'] } as unknown as Parameters<typeof sceneDressed>[0]
    const inPe = sceneDressed(kit, pe, 'everyday')
    expect(photoWardrobe(inPe, 'laughing at a joke', false, false)).toEqual(['gym shorts'])
    // A set the picture names, or the water, still wins over the kit.
    expect(photoWardrobe(inPe, 'laughing in her everyday clothes', false, false)).toEqual(['blazer'])
    expect(photoWardrobe(inPe, 'She swims a lap in the pool', false, false)).toEqual(['bikini'])
    expect(photoWardrobe(sceneDressed(kit, shot, 'everyday'), 'laughing at a joke', false, false)).toEqual(['blazer'])

    // Everyday clothes said of one person survive into their prompt, though the words are dropped.
    const sara = character({ charId: 'a', outfit: ['blazer'], peOutfit: ['striped_gym_shirt'] })
    const court = { ...pe, place: 'on a dry basketball court', people: [
      { ...pe.people[0], key: 'a', description: 'She waves in her everyday clothes' },
      { ...pe.people[1], key: 'b', description: 'She waves' }
    ] }
    const solo = buildPhotoPrompt(sceneDressed(sara, court, 'everyday'), 'everyday', scenePhotoText(court, [sara])).positive
    expect(solo).toContain('blazer')
    expect(solo).not.toContain('gym')
    expect(sceneDressed({ ...sara, charId: 'b' }, court, 'everyday')).not.toHaveProperty('sceneSet')

    // One person's swimsuit never dresses the other, on either engine.
    const mia = character({ charId: 'a', firstName: 'Mia', outfit: ['blazer'], peOutfit: ['red_gym_shirt'], swimOutfit: ['red_swimsuit'] })
    const ivy = character({ charId: 'b', firstName: 'Ivy', outfit: ['cardigan'], peOutfit: ['blue_gym_shirt'], swimOutfit: ['blue_swimsuit'] })
    const swim = { ...court, people: [
      { ...court.people[0], description: 'She waves in her swimsuit' },
      { ...court.people[1], description: 'She laughs' }
    ] }
    const pair = [sceneDressed(mia, swim, 'everyday'), sceneDressed(ivy, swim, 'everyday')] as const
    const group = buildAnimaPhotoPrompt(pair, 'everyday', scenePhotoText(swim, pair), undefined, true, undefined,
      sceneWardrobeTexts(swim, pair)).positive
    expect(group).toMatch(/red.swimsuit/)
    expect(group).toMatch(/blue.gym.shirt/)
    expect(group).not.toMatch(/blue.swimsuit/)
    const parts = sceneDuoParts(swim, pair[0], pair[1])!
    const duo = buildDuoPhotoPrompt(pair[0], pair[1], 'everyday', scenePhotoText(swim, pair), 'ppm', parts.individual,
      undefined, 'scene', parts)
    expect(duo.right).toContain('blue_gym_shirt')
    expect(duo.scene).toContain('side by side')
    const aftermath = buildDuoPhotoPrompt(pair[0], pair[1], 'everyday', scenePhotoText(swim, pair), 'ppm',
      parts.individual, undefined, 'aftermath', parts)
    expect(aftermath.scene).not.toContain('side by side')
    expect([aftermath.left, aftermath.right]).toEqual([duo.left, duo.right])
    expect(duo.right).not.toContain('blue_swimsuit')

    const broken = { ...shot!, shot: 'portrait', frame: 'knees', poster: 7, people: shot!.people.map((one, index) => index ? one : { ...one, position: 'behind the bar' }) }
    const loaded = normalizePhoto({ tier: 'everyday', sceneShot: broken }, {})?.sceneShot
    expect(loaded?.people.some(one => one.position)).toBe(false)
    expect(loaded).not.toHaveProperty('shot')
    expect(loaded).not.toHaveProperty('frame')
    expect(loaded).not.toHaveProperty('poster')
    // Two people can't both be in front, and an older photo without the new fields loads as it was.
    const twice = { ...placed, people: placed.people.map(one => ({ ...one, position: 'in front' })) }
    expect(checkScenePhoto(twice, anima)?.shot.people.some(one => one.position)).toBe(false)
    const older = { engine: 'anima', place: 'the pool hall', people: [{ key: 'a', description: 'She lines up a shot.' }] }
    expect(normalizePhoto({ tier: 'everyday', sceneShot: older }, {})?.sceneShot).toEqual(older)
  })

  it('draws an SDXL pair on the sides its people take, and keeps no other places', () => {
    const sdxl = { ...anima, engine: 'sdxl' as const, plan: { ...anima.plan, limit: 2 } }
    const pair = (left: string, right: string) => ({
      ...candidate('a', 'b'), people: candidate('a', 'b').people.map((one, index) => ({ ...one, position: [left, right][index] }))
    })
    const swapped = checkScenePhoto(pair('right', 'left'), sdxl)!.shot
    const a = { charId: 'a' }
    const b = { charId: 'b' }
    expect(duoOrder(swapped, [a, b])).toEqual([b, a])
    expect(duoOrder(checkScenePhoto(pair('left', 'right'), sdxl)!.shot, [a, b])).toEqual([a, b])
    const stacked = checkScenePhoto(pair('in front', 'behind'), sdxl)!.shot
    expect(stacked.people.some(one => one.position)).toBe(false)
    expect(duoOrder(stacked, [a, b])).toEqual([a, b])
  })
})

describe('the after-scene post and its format', () => {
  it('is a picture as before unless a post about the reader was planned, and words when no picture can be drawn', () => {
    const coin = (side: number) => () => side
    expect(scenePostFormat({ photos: true, aboutReader: false }, coin(0))).toBe('photo')
    expect(scenePostFormat({ photos: false, aboutReader: false })).toBeNull()
    expect(scenePostFormat({ photos: true, aboutReader: true }, coin(0.2))).toBe('text')
    expect(scenePostFormat({ photos: true, aboutReader: true }, coin(0.8))).toBe('photo')
    expect(scenePostFormat({ photos: false, aboutReader: true }, coin(0.8))).toBe('text')
  })

  it('files words for the planned poster, including when a photo has nothing visual', () => {
    const about = { ...anima.plan, poster: 'b', aboutReader: true }
    const words = { ...anima, plan: { ...about, format: 'text' as const } }
    expect(checkSceneText({ post: true, poster: 'reader', caption: ' hey @reader ', comments: [] }, words))
      .toEqual({ poster: 'b', caption: 'hey @reader', comments: [] })
    expect(checkSceneText({ post: false, caption: 'hi' }, words)).toBeNull()
    const fallback = { ...candidate('a'), moment: 'words' }
    expect(checkSceneText(fallback, { ...anima, plan: about })?.poster).toBe('b')
    expect(checkSceneText(fallback, anima)).toBeNull()
    expect(checkScenePhoto(fallback, { ...anima, plan: about })).toBeNull()
  })

  it('names everyone by character key in the call and turns the answer back into roster keys', () => {
    const roster = {
      id1: { ...person, firstName: 'Winter', lastName: 'Yang', relationships: { id2: 'friends' } },
      id2: { ...person, firstName: 'Gwen', lastName: 'Tennyson' },
      id3: { ...person, firstName: 'Twin', lastName: 'Lee' },
      id4: { ...person, firstName: 'Twin', lastName: 'Lee' }
    }
    const named = sceneCallByCharKey({ ...anima, roster, cooldown: [['id1', 'id2']], plan: { ...anima.plan, poster: 'id1', candidates: ['id2'] } })
    expect(Object.keys(named.call.roster)).toEqual(['winter_yang', 'gwen_tennyson', 'id3', 'id4'])
    expect(named.call.roster.winter_yang.relationships).toEqual({ gwen_tennyson: 'friends' })
    expect(named.call.cooldown).toEqual([['winter_yang', 'gwen_tennyson']])
    expect(named.call.plan).toMatchObject({ poster: 'winter_yang', candidates: ['gwen_tennyson'] })
    expect(named.answerById({ post: true, main_key: 'gwen_tennyson', people: [{ key: 'gwen_tennyson' }, { key: 'id3' }] }))
      .toEqual({ post: true, main_key: 'id2', people: [{ key: 'id2' }, { key: 'id3' }] })
  })


})

describe('the reader in an after-scene photo', () => {
  const roster = { ...anima.roster, reader: { ...person, names: ['the reader', 'Alex'], reader: true as const } }
  const withReader = { ...anima, roster, plan: { ...anima.plan, candidates: ['b', 'reader'] } }
  it('keeps non-friends in an Anima picture only alongside the reader', () => {
    const call = { ...withReader, plan: { ...withReader.plan, candidates: ['b', 'c', 'reader'] } }
    const pictured = (answer: ReturnType<typeof candidate>) =>
      checkScenePhoto(answer, call, undefined, key => key === 'b')?.shot.people.map(one => one.key)
    expect(pictured(candidate('a', 'c', 'reader'))).toEqual(['a', 'c', 'reader'])
    expect(pictured(candidate('a', 'c', 'b'))).toEqual(['a', 'b'])
    expect(pictured(candidate('a', 'c'))).toEqual(['a'])
    expect(pictured({ ...candidate('c'), shot: 'by_poster' })).toBeUndefined()
  })

  it('allows the reader only when planned and alone only in a shot the poster takes', () => {
    expect(checkScenePhoto(candidate('a', 'reader', 'b'), withReader)?.shot.people.map(one => one.key))
      .toEqual(['a', 'reader', 'b'])
    expect(checkScenePhoto(candidate('reader'), withReader)).toBeNull()
    expect(checkScenePhoto({ ...candidate('reader'), shot: 'by_poster' }, withReader)?.shot.people.map(one => one.key))
      .toEqual(['reader'])
    expect(checkScenePhoto(candidate('a', 'reader'), { ...withReader, plan: { ...withReader.plan, limit: 1 } })).toBeNull()
    expect(checkScenePhoto(candidate('a', 'reader'), anima)?.shot.people.map(one => one.key)).toEqual(['a'])
  })

  it('loads old looks and keeps fallback clothes, the reader adapter and the new field locks', () => {
    const old = { ...emptyPlayerLook(), upperBody: 'yellow hoodie' }
    expect(parsePlayerLook(old)).toEqual(old)
    const look = { ...old, lowerBody: 'jeans, boots', nudeBody: 'trimmed_pubic_hair',
      locks: { lowerBody: true }, lora: { name: 'reader.safetensors' } }
    expect(parsePlayerLook(look)).toEqual(look)
    expect(rerollPlayerLook(look, 'female', () => 0, SCENE_LOOK_FIELDS)).toMatchObject({
      lowerBody: 'jeans, boots', nudeBody: 'female_pubic_hair'
    })
    const shot = checkScenePhoto(candidate('reader', 'a'), withReader)!.shot
    const reader = scenePhotoReader('Alex', 'female', look, 'sdxl')
    const stored = normalizePhoto({ tier: 'everyday', sceneShot: { ...shot, engine: 'sdxl', reader } }, {})
    expect(stored?.sceneShot?.reader).toEqual(reader)
    expect(sceneReaderPerson(reader)).toMatchObject({
      charId: 'reader', outfit: ['yellow hoodie', 'jeans', 'boots'], lora: look.lora
    })
    expect(scenePhotoReader('Alex', 'female', look, 'anima', 'green sweater, skirt').look)
      .toEqual({ head: '', headAccessories: '', body: '', upperBody: 'green sweater, skirt' })
  })

})

describe('the words of a scene photo', () => {
  const may = character({ charId: 'a', firstName: 'May', lastName: 'Rose' })
  const shotOf = (person: Record<string, string>, place = 'the quad') => checkScenePhoto({
    ...candidate('a'), place, people: [{ ...candidate('a').people[0], ...person }]
  }, anima)!.shot

  it('takes out a name as written, not the word it shares', () => {
    const text = scenePhotoText(shotOf({ action: 'She smells a rose and says she may stay. Rose laughs.' }, 'The rose garden'), [may])
    expect(text).toContain('The rose garden')
    expect(text).toContain('smells a rose and says she may stay. her laughs')
    // A place called by her name keeps it.
    expect(scenePhotoText(shotOf({ action: 'She waits in the Rose Garden' }), [may])).toContain('in the Rose Garden')
  })

  it('keeps her own phone in a candid photo and reads a bare "nothing" alone as closed eyes', () => {
    expect(scenePhotoText(shotOf({ looking_at: 'her phone' }), [may])).toContain('Looking at her phone')
    expect(scenePhotoText(shotOf({ looking_at: 'the camera screen' }), [may])).toContain('Looking at the screen')
    expect(scenePhotoText(shotOf({ looking_at: 'the camera' }), [may])).toContain('Looking at the viewer')
    expect(scenePhotoText(shotOf({ looking_at: 'nothing in particular' }), [may])).not.toContain('Eyes closed')
    expect(scenePhotoText(shotOf({ looking_at: 'nothing' }), [may])).toContain('Eyes closed')
    // The tags agree with the words: only a camera that is not hers looks back.
    expect(sceneShotTags(shotOf({ looking_at: 'her camera' }), 1).positive).not.toContain('looking at viewer')
    expect(sceneShotTags(shotOf({ looking_at: 'the camera screen' }), 1).positive).not.toContain('looking at viewer')
    expect(sceneShotTags(shotOf({ looking_at: 'the camera' }), 1).positive).toContain('looking at viewer')
  })
})

describe('bare under the covers in an aftermath photo', () => {
  const her = character({ charId: 'a', outfit: ['blazer'] })
  const him = character({ charId: 'b', outfit: ['hoodie'] })
  const moment = 'She lies bare under the sheets while he sits on the edge of the bed in his hoodie and boxers'
  const shot = (a: string, b: string) => ({
    engine: 'anima', framing: 'together', place: moment, poster: 'a',
    people: [{ key: 'a', description: a }, { key: 'b', description: b }]
  }) as unknown as Parameters<typeof sceneDressed>[1]

  it('undresses only the person whose own words have them bare under the covers', () => {
    const picture = shot('She lies bare under the sheets', 'He sits on the edge of the bed in his hoodie')
    expect(sceneDressed(her, picture, 'suggestive').outfit).toEqual(['naked_sheet'])
    expect(sceneDressed(him, picture, 'suggestive').outfit).toEqual(['hoodie'])
    // One sentence given to both, or only the shared place, does not say who is bare.
    expect(sceneDressed(her, shot(moment, moment), 'suggestive').outfit).toEqual(['blazer'])
    expect(sceneDressed(him, shot(moment, moment), 'suggestive').outfit).toEqual(['hoodie'])
    expect(sceneDressed(her, shot('', ''), 'suggestive').outfit).toEqual(['blazer'])
  })

  it('reads the moment as the only person\'s own words', () => {
    const alone = {
      engine: 'anima', framing: 'her', place: 'In the morning light she lies bare beneath tangled white linen sheets.', poster: 'a',
      people: [{ key: 'a', description: 'She rests her chin on the mattress with a lazy smirk.' }]
    } as unknown as Parameters<typeof sceneDressed>[1]
    expect(sceneDressed(her, alone, 'suggestive').outfit).toEqual(['naked_sheet'])
  })

  it('reads bare feet and rain on the window as dressed', () => {
    const picture = shot('Rain covers the window; she pads around in bare feet', 'He reads under the blanket')
    expect(sceneDressed(her, picture, 'suggestive').outfit).toEqual(['blazer'])
    expect(sceneDressed(him, picture, 'suggestive').outfit).toEqual(['hoodie'])
  })
})
