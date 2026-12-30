import { heldClothing } from './photoPose'
import { genderOf } from './photoGender'
import {
  customOutfitSlotsIn,
  outfitTagsFor,
  type CustomOutfitSlot,
  type Character
} from '@vx/modkit/shared'
import { says, saysAny } from './photoWords'
import { framingOf, type Framing } from './photoFraming'

/**
 * Which of her own wardrobes a photograph shows.
 *
 * Every character owns a main outfit, a PE kit and a swimsuit, and may own custom sets besides.
 * A picture of her at the pool is a picture of her swimsuit — her tags, not a swimsuit the
 * checkpoint invents — so a caption that names one of her sets, or the place or activity that
 * set is for, is drawn in it.
 */

/** Garments that can only be her swimsuit. Named outright, they win over anything else. */
const SWIM_GARMENTS = [
  'swimsuit',
  'swimwear',
  'bikini',
  'one-piece',
  'bathing suit',
  'swim trunks',
  'swim shorts'
]

/** Garments that can only be her PE kit. */
const PE_GARMENTS = [
  'pe kit',
  'pe uniform',
  'pe clothes',
  'gym clothes',
  'gym kit',
  'sportswear',
  'tracksuit',
  'activewear',
  'gym uniform'
]

// A particular garment stays in her words, even when she wears it at practice.
const SPORTS_PIECES = [
  'rash guard',
  'rashguard',
  'wetsuit',
  'board shorts',
  'boardshorts',
  'gym shorts',
  'running shorts',
  'athletic shorts',
  'track pants',
  'sports bra',
  'sports jersey',
  'team jersey',
  'basketball jersey',
  'soccer jersey',
  'gym leggings',
  'workout leggings',
  'yoga pants'
]

/** Words in her description that say she is already dressed for the picture. */
const CLOTHING_WORDS = [
  'wearing',
  'dressed',
  'outfit',
  'clothes',
  // Everything the coverage tables in `photoBody` know as clothing, so the two agree on what
  // dresses her.
  'dress',
  'sundress',
  'gown',
  'coat',
  'raincoat',
  'jacket',
  'hoodie',
  'sweater',
  'cardigan',
  'shirt',
  'blouse',
  'top',
  'tank top',
  'crop top',
  'uniform',
  'pyjamas',
  'pajamas',
  'jeans',
  'trousers',
  'pants',
  'shorts',
  'skirt',
  'towel',
  'bra',
  'bralette',
  'bikini',
  'swimsuit',
  'swimwear',
  'one-piece',
  'lingerie',
  'negligee',
  'corset',
  'panties',
  'underwear',
  'thong',
  'g-string',
  'leggings',
  'stockings',
  'robe',
  'bathrobe',
  'kimono',
  'yukata',
  'apron',
  'costume',
  ...SPORTS_PIECES
]

/** These go with her set rather than replacing it. */
const ACCESSORIES = [
  'hat',
  'beanie',
  'cap',
  'goggles',
  'scarf',
  'glasses',
  'sunglasses',
  'earrings',
  'necklace',
  'choker',
  'bracelet',
  'ring',
  'bag',
  'purse',
  'backpack',
  'hair clip',
  'ribbon',
  'headphones',
  'watch'
]

/** A garment or outfit, apart from words that can introduce an accessory alone. */
const GARMENT_WORDS = CLOTHING_WORDS.filter((word) => word !== 'wearing' && word !== 'dressed')

/** Whether her description dresses her, in which case her everyday wardrobe stays out of it. */
export function describesClothing(photoPrompt: string): boolean {
  // "on top of the bed" is a place, not something she has on.
  const text = withoutHeldClothing(photoPrompt).toLowerCase().replace(/\btop of\b/g, '')
  return (
    saysAny(text, GARMENT_WORDS) ||
    (!saysAny(text, ACCESSORIES) && saysAny(text, ['wearing', 'dressed']))
  )
}

/** Her main outfit, called what the brief calls it. */
const MAIN_NAMES = [
  ...['everyday', 'usual'].flatMap((kind) =>
    ['clothes', 'cloth', 'outfit'].map((garment) => `${kind} ${garment}`)
  ),
  ...['her', 'his', 'their'].flatMap((who) =>
    ['clothes', 'cloth', 'outfit'].flatMap((garment) => [
      `${who} ${garment}`,
      `${who} own ${garment}`
    ])
  )
]

/**
 * Where she would be in her swimsuit; used only when the caption names no clothes of its own, and
 * only where the picture may be suggestive — a swimsuit is, so an everyday picture at the pool is
 * of her in her ordinary clothes rather than one past what the gate allowed.
 */
const SWIM_PLACES = [
  'pool', 'poolside', 'beach', 'swimming', 'swim',
  'lido', 'in the lake', 'waterpark', 'water park', 'waterslide', 'snorkeling'
]

/** What she would be doing in her PE kit; the same rule. */
const PE_PLACES = [
  'pe',
  'gym',
  'workout',
  'working out',
  'running',
  'jogging',
  'training',
  'yoga',
  'stadium',
  'turf',
  'track',
  'practice'
]

const SPORTS_ACTIVITIES = [
  'after sports',
  'playing sports',
  'competing on sports day',
  'warm-up stretches',
  'warmup stretches',
  'doing laps',
  'sprint drills',
  'doing drills',
  'playing tennis',
  'playing volleyball',
  'playing basketball',
  'shooting hoops',
  'playing badminton',
  'playing soccer',
  'playing football',
  'playing softball',
  'doing gymnastics',
  'doing weightlifting',
  'lifting weights'
]

/** Garments a described item can identify within a set; accessories alone do not select one. */
const GARMENT_NOUNS = [
  'boxers',
  'briefs',
  'trunks',
  'skirt',
  'shirt',
  'blouse',
  'sweater',
  'cardigan',
  'hoodie',
  'top',
  'dress',
  'coat',
  'jacket',
  'raincoat',
  'shorts',
  'pants',
  'trousers',
  'jeans',
  'bra',
  'panties',
  'bikini',
  'swimsuit',
  'uniform',
  'camisole',
  'leggings',
  'robe'
]

const HELD_GARMENT = new RegExp(heldClothing(
  `(?:${['bikini top', 'bikini bottom', 'lingerie set', ...SWIM_GARMENTS, ...PE_GARMENTS,
    ...GARMENT_WORDS, ...GARMENT_NOUNS].join('|')})(?:s|es)?`, true
).source, 'gi')

/** Mask just the prop, keeping offsets for removing worn set names from the original sentence. */
export function withoutHeldClothing(text: string): string {
  return text.replace(HELD_GARMENT, span => {
    // Keep a worn garment beside a different prop, in either order.
    if (/\b(?:in|wearing|dressed)\b/i.test(span)) return span
    return ' '.repeat(span.length)
  })
}

const SWIM_ACCESSORY = /\bswim(?:ming)? (?=caps?\b|goggles?\b)/gi

/** A cap or goggles alone say nothing about the activity. */
function wardrobeText(text: string): string {
  return withoutHeldClothing(text).toLowerCase().replace(SWIM_ACCESSORY, '')
}

/** Keep individual clothes in a pair when a prop or sports cue could otherwise replace them. */
export function pairWornClothes(caption: string): boolean {
  const text = wardrobeText(caption)
  return describesClothing(text) && (
    text !== caption.toLowerCase() || saysAny(text, SPORTS_PIECES) || saysAny(text, SPORTS_ACTIVITIES)
  )
}

/** The custom set whose name the caption says, if any. */
function namedCustomSet(character: Character, text: string): CustomOutfitSlot | null {
  for (const slot of customOutfitSlotsIn(Object.keys(character.customOutfits ?? {}))) {
    const name = character.customOutfits?.[slot]?.name?.trim().toLowerCase()
    if (name && saysAny(text, [name])) return slot
  }
  return null
}

/** Male characters generated without a swim set still have something to wear at the pool. */
export function swimWardrobe(character: Character): readonly string[] {
  const tags = outfitTagsFor(character, 'swim')
  return genderOf(character) === 'male' && tags.length === 0
    ? ['swim_trunks', 'bare_chest', 'bare_arms', 'bare_shoulders']
    : tags
}

/** A set named in the caption, with the words that stand for its tags. */
function namedWardrobe(
  character: Character,
  text: string
): { tags: readonly string[]; names: readonly string[] } | null {
  const custom = namedCustomSet(character, text)
  const name = custom && character.customOutfits?.[custom]?.name?.trim()
  if (custom && name) {
    return {
      tags: outfitTagsFor(character, custom),
      names: [name]
    }
  }
  if (saysAny(text, SWIM_GARMENTS)) {
    return { tags: swimWardrobe(character), names: SWIM_GARMENTS }
  }
  if (saysAny(text, PE_GARMENTS) && !saysAny(text, SPORTS_PIECES)) {
    return { tags: outfitTagsFor(character, 'pe'), names: PE_GARMENTS }
  }
  return saysAny(text, MAIN_NAMES) ? { tags: character.outfit, names: MAIN_NAMES } : null
}

/**
 * A character as a scene photo has them: `sceneSet` is a set their own words in the picture named,
 * kept because the prompt drops those words, and `sceneOutfit` is what the scene had them in,
 * where not their main outfit.
 */
export type SceneDressedCharacter = Character & { sceneSet?: readonly string[]; sceneOutfit?: readonly string[] }

/** The tags of a set the text names outright, or null. */
export function photoNamedSet(character: Character, text: string): readonly string[] | null {
  return namedWardrobe(character, wardrobeText(text))?.tags ?? null
}

/** Only a named set whose tags dress her can replace its name in the prompt. */
export function photoWardrobeNames(character: SceneDressedCharacter, caption: string): readonly string[] {
  const set = namedWardrobe(character, wardrobeText(caption))
  if (character.sceneSet && set && (set.tags.length !== character.sceneSet.length ||
      set.tags.some((tag, index) => tag !== character.sceneSet?.[index]))) return []
  return set && set.tags?.length > 0 ? set.names : []
}

/**
 * Her own wardrobe for this picture as tags, or null where the caption dresses her in something
 * none of her sets is — a towel, a bra, pyjamas — which its own words then describe.
 *
 * In order: a set the character's own words in a scene photo named; a custom set named by its name; her swimsuit, PE kit or everyday clothes named
 * outright; the place or activity one of them is for, where the caption names no clothes of its
 * own; and otherwise what the scene had her in, her main outfit unless it says otherwise, unless
 * the caption has dressed her itself.
 */
export function photoWardrobe(
  character: SceneDressedCharacter,
  caption: string,
  captionDressesHer: boolean,
  swimwearAllowed: boolean
): readonly string[] | null {
  const text = wardrobeText(caption)

  if (character.sceneSet) return character.sceneSet
  const named = namedWardrobe(character, text)
  if (named) return named.tags

  const usual = character.sceneOutfit ?? character.outfit
  if (captionDressesHer) {
    const removed = removedGarments(usual, text)
    const remaining = removed.reduce((words, noun) => words.replace(removalPattern(noun), ''), text)
    if (removed.length === 0 || saysAny(remaining, GARMENT_NOUNS)) return null
    return usual
  }
  // A PE class in the water is a swimming lesson, so it is in swimwear at any tier.
  if ((swimwearAllowed || character.sceneOutfit) && saysAny(text, SWIM_PLACES)) {
    const swim = swimWardrobe(character)
    return swim.length ? swim : character.outfit
  }
  // Moving a hand over the body says nothing about the clothes.
  const activity = text.replace(/\brunning (?:(?:a|one|both|the|her|his|their|my|your) )?(?:hands?|fingers?|thumbs?|palms?)\b/g, '')
  if (saysAny(activity, PE_PLACES) || saysAny(activity, SPORTS_ACTIVITIES)) {
    const pe = outfitTagsFor(character, 'pe')
    return pe.length ? pe : character.outfit
  }
  return usual
}

const GARMENT_FILLER = new Set([
  'her',
  'his',
  'their',
  'own',
  'the',
  'and',
  'with',
  'clothes',
  'clothing'
])
const GARMENT_BREAK = [
  'and',
  'with',
  'beside',
  'near',
  'on',
  'under',
  'over',
  'above',
  'below',
  'next',
  'wearing',
  'dressed',
  ...GARMENT_NOUNS
].join('|')

/** Weights and separators carry no clothing description. */
function garmentWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/\(([^():]+):[\d.]+\)/g, '$1')
    .replace(/[_()-]/g, ' ')
    .replace(/\bminiskirt(s?)\b/g, 'mini skirt$1')
}

/** A garment noun and one of that garment's colour or style words identify its set. */
export function photoWardrobeFromGarment(
  character: Character,
  caption: string
): readonly string[] | null {
  const text = garmentWords(caption)
  const sets = [
    character.outfit,
    character.peOutfit,
    character.swimOutfit,
    ...customOutfitSlotsIn(Object.keys(character.customOutfits ?? {})).map((slot) =>
      outfitTagsFor(character, slot)
    )
  ]
  for (const tags of sets) {
    if (!tags) continue
    for (const tag of tags) {
      const words = garmentWords(tag)
      for (const noun of GARMENT_NOUNS) {
        if (!says(words, noun) || !says(text, noun)) continue
        const modifiers = words
          .split(/[^a-z]+/)
          .filter((word) => word.length >= 3 && !GARMENT_FILLER.has(word) && !says(word, noun))
        const word = `(?!(?:${GARMENT_BREAK})\\b)[a-z]+`
        const phrase = new RegExp(
          `(?:\\b${word}\\s+){0,5}\\b${noun}(?:s|es)?\\b(?:\\s+${word}){0,3}`,
          'g'
        )
        if ([...text.matchAll(phrase)].some((match) => saysAny(match[0], modifiers))) return tags
      }
    }
  }
  return null
}

export const FOOTWEAR = [
  'shoes', 'boots', 'loafers', 'heels', 'sneakers', 'sandals', 'flats', 'pumps', 'slippers',
  'flip flops', 'clogs', 'mary janes', 'footwear', 'trainers', 'oxfords'
]
const HIGH_LEGWEAR = ['thighhigh', 'thigh high', 'stocking', 'pantyhose']
const LOWER_GARMENTS = [
  'skirt', 'shorts', 'jeans', 'pants', 'trousers', 'leggings', 'tights', 'legwear',
  'bottom', 'buruma', 'bloomers', 'belt', 'thighs', 'midriff', 'navel', 'bare legs'
]
const REMOVABLE_GARMENTS = [...GARMENT_NOUNS, ...LOWER_GARMENTS, ...HIGH_LEGWEAR, 'sock', ...FOOTWEAR]

export function isFootwearOrSocks(tag: string): boolean {
  const words = garmentWords(tag)
  if (FOOTWEAR.some((word) => words.includes(word))) return true
  return saysAny(words, ['barefoot', 'bare feet']) ||
    (says(words, 'sock') && !saysAny(words, HIGH_LEGWEAR))
}

export function feetInShot(caption: string, framing: Framing | null): boolean {
  return framing === 'full' || framing === 'lower' ||
    saysAny(garmentWords(caption), [...FOOTWEAR, 'feet', 'foot', 'barefoot', 'shoe', 'sneaker'])
}

/** A garment removed from her, rather than merely shifted while she wears it. */
function removalPattern(noun: string): RegExp {
  const garment = `${noun}(?:s|es)?\\b`
  const description = "(?:\\s+(?!(?:and|with|in|wearing)\\b)[a-z'’-]+){0,3}?\\s+"
  const off = 'off(?!\\s+(?:(?:one|of|her|his|the|a)\\s+){0,4}shoulders?\\b)'
  return new RegExp(
    `\\b(?:without|took off|discarded)${description}${garment}|` +
      `\\b${garment}\\s+(?:(?:is|was)\\s+)?(?:${off}|draped over)\\b`,
    'g'
  )
}

function removedGarments(tags: readonly string[], text: string): string[] {
  const outfit = garmentWords(tags.join(' '))
  return REMOVABLE_GARMENTS.filter((noun) => says(outfit, noun) && removalPattern(noun).test(text))
}

/** Only clothes still worn and within the shot contribute outfit tags. */
export function filterPhotoWardrobe(
  tags: readonly string[],
  caption: string,
  framing: Framing | null = framingOf(caption)
): readonly string[] {
  const removed = removedGarments(tags, caption.toLowerCase())
  const upper = framing === 'waist' || framing === 'face'
  const feet = feetInShot(caption, framing)
  return tags.filter((tag) => {
    const words = garmentWords(tag)
    if (saysAny(words, removed)) return false
    if (isFootwearOrSocks(tag)) return feet
    if (saysAny(words, HIGH_LEGWEAR)) return feet || framing === 'knees'
    return !upper || !saysAny(words, LOWER_GARMENTS)
  })
}
