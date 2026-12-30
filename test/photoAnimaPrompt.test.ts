import { expect, it } from 'vitest'
import { character } from './fixtures'
import { animaOrientationOf, buildAnimaPhotoPrompt, photoPersonLabels, scenePhotoText, sceneShotTags } from '../src/shared/photoPrompt'

it('keeps the sentence, makes look tags plain, and retains the negative guards', () => {
  const person = character({
    baseAppearance: ['1girl', '(red_hair:1.3)', 'blue_eyes', '(SemiRrealism:0.8)'],
    negativeTags: ['aged_down']
  })
  const scene = 'A standing waist-up selfie on the porch'
  const { positive, negative } = buildAnimaPhotoPrompt([person], 'everyday', scene)
  expect(positive).toContain('1girl, solo')
  expect(positive).toContain('red hair, blue eyes')
  expect(positive).toContain(scene)
  expect(positive).toContain('upper body')
  expect(positive).not.toMatch(/red_hair|blue_eyes|:1\.3|SemiRrealism/i)
  expect(negative.split(', ')).toEqual(expect.arrayContaining(
    ['child', 'loli', 'aged down', 'nude', 'nipples', 'phone', 'camera']
  ))
})

it('puts each person of a group where the scene names them, and the rest after it', () => {
  const her = character({ baseAppearance: ['1girl', '(red_hair:1.3)', 'tan'] })
  const him = character({ gender: 'male', baseAppearance: ['1boy', 'black_hair'] })
  const named = buildAnimaPhotoPrompt([her, him], 'everyday',
    'At the station. The girl with red hair waves, while the boy with black hair laughs.').positive
  expect(named).toContain('1girl, 1boy')
  expect(named).toContain('A girl with red hair, tan skin, wearing coat, waves, while a boy with black hair, fair skin, wearing coat, laughs.')
  const unnamed = buildAnimaPhotoPrompt([her, him], 'everyday', 'They smile at the station.').positive
  expect(unnamed).toContain('They smile at the station. A girl with red hair, tan skin, wearing coat. A boy with black hair, fair skin, wearing coat.')
  expect(buildAnimaPhotoPrompt([her, her, him], 'everyday', 'They smile.').positive).toContain('2girls, 1boy')
  // A girl whose label is bare does not take the start of another girl's.
  const plain = character({ baseAppearance: ['1girl'] })
  const dark = character({ baseAppearance: ['1girl', 'black_hair'] })
  expect(buildAnimaPhotoPrompt([plain, dark], 'everyday', 'The girl with black hair waves at the girl.').positive)
    .toContain('A girl with black hair, fair skin, wearing coat, waves at a girl with fair skin, wearing coat')
})

it('tells apart people who share a hair colour, by shade, then length, then count', () => {
  const girl = (hair: string[]) => character({ baseAppearance: ['1girl', ...hair] })
  expect(photoPersonLabels([girl(['light_brown_hair', 'long_hair']), girl(['dark_brown_hair']), girl(['black_hair'])]))
    .toEqual(['girl with light brown hair', 'girl with dark brown hair', 'girl with black hair'])
  expect(photoPersonLabels([girl(['pink_hair', 'long_hair']), girl(['pink_hair', 'short_hair'])]))
    .toEqual(['girl with long pink hair', 'girl with short pink hair'])
  expect(photoPersonLabels([girl(['pink_hair']), girl(['pink_hair'])]))
    .toEqual(['first girl with pink hair', 'second girl with pink hair'])
})

it('removes the selfie grip and its matching hand references together', () => {
  const scene = 'a waist-up selfie shows her, holding the phone in one hand while tucking a loose strand of hair behind her ear with the other, smiling softly'
  const { positive } = buildAnimaPhotoPrompt([character()], 'everyday', scene)
  expect(positive.split('. ').at(-1)).toBe(
    'A waist-up selfie shows her tucking a loose strand of hair behind her ear, smiling softly, upper body'
  )
})

it('leaves both hands for the umbrella and crepe', () => {
  const { positive, negative } = buildAnimaPhotoPrompt([character()], 'everyday',
    'A waist-up selfie in the rain, holding an umbrella and a crepe, laughing at the viewer')
  expect(positive).toContain('A waist-up photo of her in the rain, holding an umbrella and a crepe, laughing at the viewer')
  expect(positive).not.toMatch(/selfie/i)
  expect(negative.split(', ')).toEqual(expect.arrayContaining(['phone', 'camera']))
})

it('keeps one copy of each angle, framing and gesture tag', () => {
  const { positive } = buildAnimaPhotoPrompt([character()], 'everyday',
    'a selfie in the park, from above, upper body, flashing a peace sign')
  for (const tag of ['from above', 'upper body', 'v']) {
    expect(positive.split(', ').filter(word => word === tag)).toHaveLength(1)
  }
})

it('keeps both pairs of shoes in a full-body scene selfie', () => {
  const pair = [
    character({ charId: 'a', outfit: ['dress', 'high_heels'] }),
    character({ charId: 'b', outfit: ['jeans', 'white_sneakers'] })
  ] as const
  const shot = {
    engine: 'anima' as const, poster: 'a', frame: 'full body' as const, shot: 'selfie' as const,
    people: [{ key: 'a', description: 'She holds her phone at arm’s length' }, { key: 'b', description: 'She smiles' }]
  }
  const { positive } = buildAnimaPhotoPrompt(pair, 'everyday', scenePhotoText(shot, pair),
    undefined, true, sceneShotTags(shot, 2), undefined, shot.frame)
  expect(positive).toContain('high heels')
  expect(positive).toContain('white sneakers')
  expect(positive).not.toMatch(/phone|upper body/)
})

it('infers a full shot only from worn shoes and defers to an explicit crop', () => {
  const draw = (text: string) => buildAnimaPhotoPrompt([character()], 'everyday', text).positive
  const outfit = 'in her pencil skirt, pantyhose and high heels'
  expect(draw(outfit)).toContain('full body')
  expect(draw('waist up, ' + outfit)).toContain('upper body')
  for (const text of ['waist up, ' + outfit, 'holding her high heels', 'she took off her boots']) {
    expect(draw(text)).not.toContain('full body')
  }
})

it('uses footwear for framing only when the words describe shoes being worn', () => {
  const person = character()
  for (const [scene, full] of [
    ['She pumps her fist after the quiz', false],
    ['boots up her laptop', false],
    ['in her pencil skirt and high heels', true],
    ['wearing white sneakers', true],
    ['on her heels', false]
  ] as const) {
    const { positive } = buildAnimaPhotoPrompt([person], 'everyday', scene)
    expect(positive.split(', ').includes('full body'), scene).toBe(full)
    expect(animaOrientationOf(person, 'everyday', scene, 1, 0), scene).toBe(full ? 'portrait' : 'wide')
    expect(animaOrientationOf(person, 'everyday', scene, 1, 0.99), scene).toBe('portrait')
  }
})

it('draws upright full shots tall for any head count and keeps the other shape rules', () => {
  const person = character()
  for (const roll of [0, 0.99]) {
    for (const count of [1, 2, 4]) {
      expect(animaOrientationOf(person, 'everyday', 'She smiles', count, roll, 'full body')).toBe('portrait')
    }
    expect(animaOrientationOf(person, 'everyday', 'lying on her side, full body', 1, roll))
      .toBe(roll === 0 ? 'wide' : 'portrait')
    expect(animaOrientationOf(person, 'everyday', 'in high heels', 1, roll)).toBe('portrait')
    expect(animaOrientationOf(person, 'everyday', 'in high heels', 2, roll, 'waist up')).toBe('wide')
  }
})

it('keeps the phone in a mirror selfie and drops it from an ordinary selfie', () => {
  const person = character({ baseAppearance: ['1girl', 'red_hair'] })
  const mirror = buildAnimaPhotoPrompt([person], 'everyday', 'A mirror selfie in her room, holding her phone up, smiling').positive
  expect(mirror).toMatch(/\bphone\b/)
  const ordinary = buildAnimaPhotoPrompt([person], 'everyday', 'A selfie in her room, holding her phone up, smiling').positive
  expect(ordinary).not.toMatch(/\bphone\b/)
})
