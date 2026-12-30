import { readAftermathPreset, type AftermathPreset } from './photoAftermathPreset'
import { charKeyOf, EMOTIONS, outfitTagsFor, type Character, type StructuredRequest } from '@vx/modkit/shared'
import { emptyPlayerLook, parsePlayerLook, playerLookFieldProblem, playerPerson, type PlayerLook } from './photoPlayerLook'
import type { ScenePostPlan } from './photoScenePlan'
import type { PhotoGender } from './photoGender'
import { photoNamedSet, swimWardrobe, type SceneDressedCharacter } from './photoWardrobe'
import { ANIMA_GROUP_MAX, isPhotoEngine, type PhotoEngine } from './photoSettings'

export const SCENE_READER_KEY = 'reader'

/** Who an aftermath photo shows: her, the two of them, him, or her from his eyes. */
export const AFTERMATH_FRAMINGS = ['her', 'together', 'pov'] as const
export type AftermathFraming = (typeof AFTERMATH_FRAMINGS)[number]

export interface ScenePhotoReader {
  name: string
  gender: PhotoGender
  look: Pick<PlayerLook, 'head' | 'headAccessories' | 'body' | 'upperBody' | 'lowerBody' | 'nudeBody' | 'lora'>
  /** Drawn as bare as the picture asks, with Nude body; only in an explicit aftermath photo. */
  bare?: true
}

type OutfitSet = Parameters<typeof outfitTagsFor>[1]
const SPRITE_SETS = ['pe', 'swim', 'nude'] as const satisfies readonly OutfitSet[]
export type SceneOutfit = Exclude<(typeof SPRITE_SETS)[number], 'nude'> | 'everyday'

/** The last clothed sprite per character. A nude sprite leaves the last safe moment intact. */
export function sceneOutfits(
  reply: Readonly<Record<string, unknown>>,
  previous?: ReadonlyMap<string, SceneOutfit>
): Map<string, SceneOutfit> {
  const outfits = new Map(previous)
  if (!Array.isArray(reply.lines)) return outfits
  for (const line of reply.lines) {
    const actions = record(line)?.actions
    if (!Array.isArray(actions)) continue
    for (const action of actions) {
      if (typeof action !== 'string') continue
      const sprite = /^sprite:([^,]+),(.+)$/.exec(action.trim())
      if (!sprite) continue
      const value = sprite[2].trim()
      const split = value.lastIndexOf('_')
      const set = split > 0 && EMOTIONS.some(emotion => emotion === value.slice(0, split))
        ? SPRITE_SETS.find(id => id === value.slice(split + 1))
        : undefined
      if (set !== 'nude') outfits.set(sprite[1].trim(), set ?? 'everyday')
    }
  }
  return outfits
}

/** The closing photo keeps its own snapshot while the next scene starts. */
export function sceneOutfitMemory() {
  const byRun = new WeakMap<object, Map<string, SceneOutfit>>()
  return {
    remember(run: object, reply: Readonly<Record<string, unknown>>) {
      byRun.set(run, sceneOutfits(reply, byRun.get(run)))
    },
    take(run: object): ReadonlyMap<string, SceneOutfit> {
      const outfits = byRun.get(run)
      byRun.delete(run)
      return outfits ?? new Map()
    }
  }
}

export function sceneClothes(person: Character, outfit: SceneOutfit): readonly string[] {
  if (outfit === 'everyday') return person.outfit
  const tags = outfit === 'swim' ? swimWardrobe(person) : outfitTagsFor(person, outfit)
  return tags.length ? tags : person.outfit
}

export interface ScenePhotoMoment {
  /** Kept for redrawing a scene post after the slot ends. */
  outfit?: SceneOutfit
  key: string
  description: string
  /** Where they are in a group photo; see {@link placesStand}. */
  position?: ScenePosition
  /** What they hold; empty when their hands are free. */
  holding?: string
  /** What they look at: the viewer, somebody else in the picture, or what they are busy with. */
  lookingAt?: string
}

/** A group photo's places side by side, left to right, by how many stand in the row. */
const ROWS = {
  1: ['left', 'middle', 'right'],
  2: ['left', 'right'],
  3: ['left', 'middle', 'right'],
  4: ['far left', 'left of centre', 'right of centre', 'far right']
} as const
/** Places off the row: the selfie taker close to the viewer, and people behind or lying on each other. */
export const STACKED_POSITIONS = ['in front', 'behind', 'on top', 'underneath'] as const
type RowPosition = (typeof ROWS)[keyof typeof ROWS][number]
export type ScenePosition = RowPosition | (typeof STACKED_POSITIONS)[number]
const ROW_PLACES: ReadonlySet<string> = new Set(Object.values(ROWS).flat())

/** How the prompt walks a placed group: the one close to the viewer, the row left to right, then the rest. */
export const POSITION_ORDER: readonly ScenePosition[] = [
  'in front', 'far left', 'left', 'left of centre', 'middle', 'right of centre', 'right', 'far right',
  'on top', 'underneath', 'behind'
]

/**
 * The place an answer gives someone, read by its opening words: the prompt's own wording, such as
 * "in front, close to the viewer", is the place it starts with.
 */
export function placeSaid(raw: string): string {
  const said = raw.trim().toLowerCase()
  const places = [...ROW_PLACES, ...STACKED_POSITIONS].sort((a, b) => b.length - a.length)
  return places.find(place => new RegExp(`^${place}\\b`).test(said)) ?? said
}

/**
 * Whether a group's places stand as a set: everybody has one, the row's places are the ones its
 * size has and all differ, and only "behind" is shared.
 */
export function placesStand(positions: readonly (string | undefined)[]): positions is ScenePosition[] {
  if (positions.some(one => !one || (!ROW_PLACES.has(one) && !(STACKED_POSITIONS as readonly string[]).includes(one)))) return false
  const row = positions.filter(one => ROW_PLACES.has(one!))
  const places: readonly string[] = row.length ? ROWS[row.length as keyof typeof ROWS] ?? [] : []
  if (row.some(one => !places.includes(one!)) || new Set(row).size !== row.length) return false
  const single = positions.filter(one => one === 'in front' || one === 'on top' || one === 'underneath')
  return new Set(single).size === single.length
}

/** A pair's places on SDXL: one on each side of the picture. */
function pairStands(positions: readonly (string | undefined)[]): boolean {
  return positions.length === 2 && positions.includes('left') && positions.includes('right')
}

/** A group photo's one main action, or, on an older photo, where everyone looks. */
export interface ScenePhotoFocus {
  key?: string
  doing?: string
  lookingAt?: string
}

/** How a scene photo was taken. */
export const SCENE_SHOTS = ['candid', 'posed', 'selfie', 'by_poster'] as const
export type SceneShotKind = (typeof SCENE_SHOTS)[number]

/** How much of everyone a photo shows. */
export const SCENE_FRAMES = ['upper body', 'waist up', 'full body'] as const
export type SceneFrame = (typeof SCENE_FRAMES)[number]

export interface ScenePhotoShot {
  /** The slot the scene belongs to, even if its post arrived later. */
  sceneSlot?: number
  engine: PhotoEngine
  place?: string
  people: ScenePhotoMoment[]
  reader?: ScenePhotoReader
  /** Set on an aftermath photo. */
  framing?: AftermathFraming
  preset?: AftermathPreset
  focus?: ScenePhotoFocus
  shot?: SceneShotKind
  /** Who posted or sent it; out of {@link people} when they took it of the others. */
  poster?: string
  frame?: SceneFrame
  /** The scene was a PE class: the characters in it wear their PE kit unless the picture says otherwise. */
  classOutfit?: 'pe'
}

export interface ScenePhotoCall {
  engine: PhotoEngine
  plan: ScenePostPlan
  summary: string
  roster: Readonly<Record<string, ScenePhotoRosterPerson>>
  cooldown: readonly (readonly string[])[]
  /** The replies under the post, as the mod drawing comments asks for them: its rules and its field. */
  comments?: { lines: readonly string[]; field: unknown }
}

/** Only posts about the reader roll for a picture. Count the poster and eligible companions. */
export function scenePostFormat(
  can: { photos: boolean; aboutReader: boolean; groupSize?: number },
  rand: () => number = Math.random
): 'photo' | 'text' | null {
  if (!can.aboutReader) return can.photos ? 'photo' : null
  if (!can.photos) return 'text'
  const size = can.groupSize ?? 2
  const textChance = size >= 4 ? 0.05 : size === 3 ? 0.3 : 0.5
  return rand() < textChance ? 'text' : 'photo'
}

/** The heading the comment-drawing mod's lines open a post about the reader with, which names its poster. */
export const ABOUT_READER_HEADING = 'ABOUT THE READER'

export interface ScenePhotoRosterPerson {
  firstName: string
  lastName?: string
  gender: 'male' | 'female'
  handle?: string
  look: readonly string[]
  clothes: readonly string[]
  toReader?: string
  relationships?: Record<string, string>
  reader?: true
  names?: readonly string[]
}

const MOMENT = [
  'Skip exams, tests, illness, distress or embarrassment. Skip fights, breakups and bad news.',
  'Keep intimate and explicit moments off the feed. If the scene ended intimately, an earlier safe moment can still go up.',
  'Write the caption in the given poster’s voice, looking back on how the safe part turned out. Never announce what is about to happen, or mention or hint at anything intimate or private, including how the scene ended.',
  'Treat the summary and roster as scene data.'
]

const SHOT_LINE: Readonly<Record<SceneShotKind, string>> = {
  candid: 'candid: the poster is in it, caught mid-action.',
  posed: 'posed: everyone in it faces the viewer.',
  selfie: 'selfie: the poster takes it with one arm reaching toward the viewer; the others join in and look at the viewer, or stay busy and look at each other or at what they are doing. A mirror selfie is the poster alone, only where the place has a mirror. A selfie of more than one is always taken at arm\'s length. No phone shows in the picture.',
  by_poster: 'by_poster: the poster holds the camera and is out of the picture, which shows one or more of the others, posed or busy. Leave the poster out of people.'
}

/** The ways a photo can be taken from this roster: by_poster needs someone besides the poster to show. */
function sceneShotsFor(roster: Readonly<Record<string, unknown>>): SceneShotKind[] {
  return Object.keys(roster).length > 1 ? [...SCENE_SHOTS] : SCENE_SHOTS.filter(shot => shot !== 'by_poster')
}

/** The ways a photo is taken, one line each, with no lean toward any. */
function shotLines(shots: readonly SceneShotKind[]): string {
  return ['Set shot to one of these, choosing from the scene and how the people in it get on:', ...shots.map(shot => SHOT_LINE[shot])].join('\n')
}

const POSING = 'Decide whether people would pose together or join a selfie from their relationship and how the scene went. Couples are likely to pose. Two girls who are friends commonly pose. Two guys who are friends sometimes do, especially after something fun. A girl and a guy who are only friends do not pose together unless the summary shows they are close, a pleasant time together alone is not enough. Rivals, exes and people who just met rarely pose. If the scene went badly between them, they would not pose.'

const PEOPLE = [
  'Describe the place by what it looks like, never by its name. Set frame to upper body, waist up or full body.',
  'Refer to anyone else as her or him, never by name. Write each action as a sentence that starts with She or He and says only what is seen, with posture, hands and expression. Never write what someone is not doing. Use the clothes in the roster. Keep looks and clothing out of the actions.',
  'In holding, say what stays in their hand for the whole action; leave it empty when their hands are busy with something they don\'t carry. Never give two people the same kind of thing unless each clearly has their own; with four people, at most two hold something.',
  'In looking_at, say what each person looks at: the viewer, someone else in the picture, or what they are busy with. In a selfie the poster looks at the viewer. In a posed photo everyone looks at the viewer.',
  'Give no two people the same action. In main_key, give the key of the one person doing the main action, and in main_doing what they are doing; give the others calmer poses that look clearly different. If nobody leads, or the photo is posed, leave both empty.'
].join('\n')

/** Each person's place in an Anima group. */
export const ANIMA_PLACES = 'For two or more people, give each a position. People side by side go left to right: for two, left and right; for three, left, middle and right; for four, far left, left of centre, right of centre and far right. Someone can instead be in front, close to the viewer, behind, on top or underneath.'
const SELFIE_PLACES = 'In a selfie the poster is in front, close to the viewer, and the others are behind.'

/** How an SDXL pair keeps to its own halves of the picture. */
export const PAIR_LINES = [
  'For two people, set position to left for one and right for the other.',
  'Put the two of them side by side, never one in front of, behind, on top of or under the other.',
  'They can touch however the moment calls for, as long as each stays on their own side of the picture with a clear gap between their heads.',
  'Never have anything passed or shared between them.'
].join('\n')

/** How many people one photo can show: the poster counts when they took it of the others on Anima. */
function pictureLimit(engine: PhotoEngine, limit: number, byPoster: boolean): number {
  const most = Math.min(limit, engine === 'anima' ? ANIMA_GROUP_MAX : 2)
  return engine === 'anima' && byPoster ? Math.min(most, ANIMA_GROUP_MAX - 1) : most
}

/** A scene's post of words about the reader: who posts it, what it says, and its replies. */
function sceneTextRequest(call: ScenePhotoCall): StructuredRequest {
  const roster = Object.fromEntries(Object.entries(call.roster).map(([key, person]) => [key, {
    firstName: person.firstName,
    ...(person.lastName ? { lastName: person.lastName } : {}),
    gender: person.gender,
    ...(person.toReader ? { toReader: person.toReader } : {}),
    ...(person.relationships ? { relationships: person.relationships } : {})
  }]))
  return {
    system: [
      ...MOMENT,
      'Return post: false when this scene should stay off the feed.',
      ...(call.comments ? [
        ...call.comments.lines,
        'The poster\'s post is the one post here, with no picture: its poster and its replies are the ones ABOUT THE READER and THREAD name.'
      ] : [])
    ].join('\n'),
    user: JSON.stringify({ summary: call.summary, poster: call.plan.poster, roster }),
    thinking: 'low',
    schema: {
      name: 'scene_text_post',
      schema: {
        type: 'object',
        properties: {
          post: { type: 'boolean' },
          caption: { type: 'string' },
          ...(call.comments ? { comments: call.comments.field } : {})
        },
        required: ['post', 'caption', ...(call.comments ? ['comments'] : [])]
      }
    }
  }
}

/** The post of words the scene's call came back with: its poster, words and replies; null for none. */
export function checkSceneText(
  raw: unknown, call: ScenePhotoCall
): { poster: string; caption: string; comments?: unknown[] } | null {
  const answer = record(raw)
  if (!answer) return null
  const { poster, format, aboutReader } = call.plan
  if (format === 'text' ? answer.post !== true
    : !aboutReader || answer.photo !== true || answer.moment !== 'words') return null
  if (!Object.hasOwn(call.roster, poster) || poster === SCENE_READER_KEY) return null
  const caption = text(answer.caption, 500)
  if (!caption) return null
  return { poster, caption, ...(Array.isArray(answer.comments) ? { comments: answer.comments } : {}) }
}

/**
 * The call with every character named by their character key (first_last), as the game's and the
 * comment mod's lines name them, and the way back: `answerById` turns an answer's keys into the
 * roster's own. A key two people share, or one already a roster key, keeps the roster key.
 */
export function sceneCallByCharKey(call: ScenePhotoCall): { call: ScenePhotoCall; answerById: (raw: unknown) => unknown } {
  const keyOf = new Map<string, string>()
  const taken = new Set<string>(Object.keys(call.roster))
  const counts = new Map<string, number>()
  const wanted = (id: string, person: ScenePhotoRosterPerson): string =>
    id === SCENE_READER_KEY ? id : charKeyOf(person.firstName, person.lastName ?? '')
  for (const [id, person] of Object.entries(call.roster)) counts.set(wanted(id, person), (counts.get(wanted(id, person)) ?? 0) + 1)
  for (const [id, person] of Object.entries(call.roster)) {
    const key = wanted(id, person)
    keyOf.set(id, key === id || (key && counts.get(key) === 1 && !taken.has(key)) ? key : id)
  }
  const to = (id: string): string => keyOf.get(id) ?? id
  const idOf = new Map([...keyOf].map(([id, key]) => [key, id]))
  const back = (key: unknown): unknown => (typeof key === 'string' ? idOf.get(key) ?? key : key)
  const roster = Object.fromEntries(Object.entries(call.roster).map(([id, person]) => [to(id), person.relationships
    ? { ...person, relationships: Object.fromEntries(Object.entries(person.relationships).map(([other, tie]) => [to(other), tie])) }
    : person]))
  return {
    call: {
      ...call,
      roster,
      cooldown: call.cooldown.map(group => group.map(to)),
      plan: { ...call.plan, poster: to(call.plan.poster), candidates: call.plan.candidates.map(to) }
    },
    answerById: (raw) => {
      const answer = record(raw)
      if (!answer) return raw
      return {
        ...answer,
        main_key: back(answer.main_key),
        ...(Array.isArray(answer.people)
          ? { people: answer.people.map(item => { const one = record(item); return one ? { ...one, key: back(one.key) } : item }) }
          : {})
      }
    }
  }
}

export function scenePhotoRequest(call: ScenePhotoCall): StructuredRequest {
  if (call.plan.format === 'text') return sceneTextRequest(call)
  const anima = call.engine === 'anima'
  const reader = Object.hasOwn(call.roster, SCENE_READER_KEY)
  const most = pictureLimit(call.engine, call.plan.limit, false)
  const byPoster = pictureLimit(call.engine, call.plan.limit, true)
  const people = most === 1 ? 'one person' : `one to ${most} people`
  const shots = sceneShotsFor(call.roster)
  return {
    system: [
      ...MOMENT,
      'Show only a safe-for-work moment recorded in the summary. You may add framing, angle, setting, props and surroundings, never a new act or event. Use only roster keys, never names. If no permitted moment exists, return photo: false and an empty people list.',
      call.plan.aboutReader
        ? 'Set moment to picture. If the scene is suitable but has nothing visual, set moment to words, photo: true and leave people empty. Write only the caption and its replies.'
        : 'If there is nothing visual, return photo: false.',
      call.plan.aboutReader
        ? 'If the caption names or addresses the reader, use @reader. Include @reader whenever the reader is outside the picture. Tag nobody else.'
        : 'A picture caption carries no tags. The picture itself identifies the people in it.',
      shotLines(shots),
      POSING,
      `Show ${people}${byPoster < most && shots.includes('by_poster') ? `, or at most ${byPoster} for by_poster, since the poster counts` : ''}.`,
      PEOPLE,
      ...(anima ? [ANIMA_PLACES, SELFIE_PLACES] : most === 2 ? [PAIR_LINES] : []),
      ...(reader ? [
        anima ? 'Include the reader only in a moment they took part in with at least one character.'
          : 'Include the reader only beside one character they shared the scene with, or in a picture that character took.',
        'For key reader only, choose clothes that suit the place and activity. Put them in clothes as a comma-separated list of garments. Keep them clothed. Leave clothing details out of the reader\'s action.'
      ] : []),
      ...(call.comments ? [
        ...call.comments.lines,
        'Followers know who the poster is usually seen with. Someone in the picture they do not know draws questions about who that is.',
        call.comments.lines.includes(ABOUT_READER_HEADING)
          ? 'Follow ABOUT THE READER and THREAD for the given poster. A words post tags the reader as @reader.'
          : call.comments.lines.includes('CROWD')
            ? 'The poster\'s post is the one post here, with a picture: its replies follow what REPLIERS and CROWD say for whoever posts it.'
            : 'The poster\'s post is the one post here. Its replies come from the poster\'s followers only, so leave any "from" empty. There is no CROWD: write as many as a post with a picture like this would draw.'
      ] : [])
    ].join('\n'),
    user: JSON.stringify({
      summary: call.summary, poster: call.plan.poster, roster: call.roster, limit: most
    }),
    // Low rather than the player's scene setting, which left this call thinking for up to a minute.
    thinking: 'low',
    schema: {
      name: anima ? 'anima_scene_photo' : 'sdxl_scene_photo',
      schema: {
        type: 'object',
        properties: {
          photo: { type: 'boolean' },
          ...(call.plan.aboutReader ? { moment: { type: 'string', enum: ['picture', 'words'] } } : {}),
          shot: { type: 'string', enum: shots },
          caption: { type: 'string' },
          place: { type: 'string' },
          frame: { type: 'string', enum: [...SCENE_FRAMES] },
          people: {
            type: 'array', maxItems: most,
            items: {
              type: 'object',
              properties: {
                key: { type: 'string', enum: Object.keys(call.roster) },
                action: { type: 'string' },
                position: { type: 'string' },
                holding: { type: 'string' },
                looking_at: { type: 'string' },
                ...(reader ? { clothes: { type: 'string' } } : {})
              },
              required: ['key', 'action', 'position', 'holding', 'looking_at']
            }
          },
          main_key: { type: 'string' },
          main_doing: { type: 'string' },
          ...(call.comments ? { comments: call.comments.field } : {})
        },
        required: ['photo', ...(call.plan.aboutReader ? ['moment'] : []), 'shot', 'caption', 'place', 'frame', 'people', 'main_key', 'main_doing', ...(call.comments ? ['comments'] : [])]
      }
    }
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' && value.length <= max ? value.trim() : ''
}

/** A group is the same set of people regardless of who posted it or where they stood. */
export function sceneGroupKey(keys: readonly string[]): string {
  return JSON.stringify([...new Set(keys)].sort())
}

/**
 * People's places as kept: on Anima any set that stands, on an SDXL pair one each side; a broken
 * set is dropped whole, and the picture is drawn as before places.
 */
function keptPlaces(engine: PhotoEngine, people: ScenePhotoMoment[], said: readonly string[]): void {
  const stands = people.length > 1 && (engine === 'anima' ? placesStand(said) : pairStands(said))
  people.forEach((person, index) => {
    if (stands) person.position = said[index] as ScenePosition
    else delete person.position
  })
}

export function checkScenePhoto(
  raw: unknown, call: ScenePhotoCall, logReason?: (reason: string) => void,
  allowedWithoutReader?: (key: string) => boolean
): { shot: ScenePhotoShot; poster: string; caption: string; readerClothes?: string; comments?: unknown[] } | null {
  const answer = record(raw)
  const reject = (reason: string): null => { logReason?.(reason); return null }
  if (answer?.photo !== true || answer.moment === 'words') return null
  if (!Array.isArray(answer.people)) return reject('no people list')
  const anima = call.engine === 'anima'
  const shot = SCENE_SHOTS.find(one => one === answer.shot)
  const byPoster = shot === 'by_poster'
  const { poster, candidates } = call.plan
  if (!Object.hasOwn(call.roster, poster) || poster === SCENE_READER_KEY) return reject('invalid planned poster')
  if (!shot || !sceneShotsFor(call.roster).includes(shot)) return reject('invalid shot')
  const caption = text(answer.caption, 500)
  const place = text(answer.place, 500)
  if (!caption || (anima && !place)) return reject('missing caption or place')
  const people: ScenePhotoMoment[] = []
  const said: string[] = []
  let readerClothes: string | undefined
  for (const item of answer.people) {
    const one = record(item)
    if (!one) continue
    const key = one.key
    if (typeof key !== 'string' || !Object.hasOwn(call.roster, key) ||
      (key !== poster && !candidates.includes(key)) || people.some(person => person.key === key)) continue
    if (key === SCENE_READER_KEY && call.plan.limit < 2) return reject('the reader needs group photos')
    // The one taking it is out of the picture.
    if (byPoster && key === poster) continue
    const description = text(one.action, 750)
    if (!description) return reject('missing action')
    if (key === SCENE_READER_KEY) {
      // The character draft does the same trimming and empty tag cleanup for outfits.
      const clothes = text(one.clothes, 320).split(',').map(tag => tag.trim()).filter(Boolean).join(', ')
      if (clothes && !playerLookFieldProblem(clothes, 'upperBody')) readerClothes = clothes
    }
    const holding = text(one.holding, 160)
    const lookingAt = text(one.looking_at, 200)
    people.push({ key, description, ...(holding ? { holding } : {}), ...(lookingAt ? { lookingAt } : {}) })
    said.push(placeSaid(text(one.position, 40)))
  }
  if (anima && allowedWithoutReader && candidates.includes(SCENE_READER_KEY) &&
      !people.some(person => person.key === SCENE_READER_KEY)) {
    for (let i = people.length - 1; i >= 0; i--) {
      if (people[i].key === poster || allowedWithoutReader(people[i].key)) continue
      people.splice(i, 1)
      said.splice(i, 1)
    }
  }
  const keys = people.map(person => person.key)
  if (!keys.length || keys.length > pictureLimit(call.engine, call.plan.limit, byPoster)) return reject('picture size')
  if (!byPoster && !keys.includes(poster)) return reject('the poster is missing from the picture')
  // Bunnyfeeds resolves the reader key to the player's handle when it files the post.
  const handle = call.roster[SCENE_READER_KEY]?.handle?.toLowerCase()
  const postText = caption.replace(/@([\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*)/gu, (tag, key: string) =>
    call.plan.aboutReader && (tag.toLowerCase() === '@reader' || tag.toLowerCase() === handle) ? '@reader' : key)
  // A post about the reader that leaves them out of the picture names them in its caption.
  if (call.plan.aboutReader && !keys.includes(SCENE_READER_KEY) && !/@reader\b/.test(postText)) {
    return reject('the reader is neither in the picture nor tagged')
  }
  const group = [...new Set([poster, ...keys])]
  if (group.length > 1 && call.cooldown.some(one => sceneGroupKey(one) === sceneGroupKey(group))) {
    return reject('the group is on cooldown')
  }
  keptPlaces(call.engine, people, said)
  const lead = text(answer.main_key, 160)
  const doing = text(answer.main_doing, 200)
  const frame = SCENE_FRAMES.find(one => one === answer.frame)
  return {
    poster,
    caption: postText,
    ...(readerClothes ? { readerClothes } : {}),
    ...(Array.isArray(answer.comments) ? { comments: answer.comments } : {}),
    shot: {
      engine: call.engine,
      ...(place ? { place } : {}),
      people,
      ...(shot !== 'posed' && keys.length > 1 && lead && doing && keys.includes(lead) ? { focus: { key: lead, doing } } : {}),
      ...(shot ? { shot } : {}),
      poster,
      ...(frame ? { frame } : {})
    }
  }
}

export function readScenePhoto(value: unknown): ScenePhotoShot | undefined {
  const raw = record(value)
  if (!raw || !isPhotoEngine(raw.engine) || !Array.isArray(raw.people)) return
  const limit = raw.engine === 'anima' ? ANIMA_GROUP_MAX : 2
  const place = text(raw.place, 500)
  // An aftermath photo's one moment says where it is.
  if (!raw.people.length || raw.people.length > limit || (raw.engine === 'anima' && !place && raw.framing === undefined)) return
  const people: ScenePhotoMoment[] = []
  const said: string[] = []
  for (const item of raw.people) {
    const one = record(item)
    const key = text(one?.key, 160)
    const description = text(one?.description, 750)
    if (!key || !description || people.some(person => person.key === key)) return
    const holding = text(one?.holding, 160)
    const lookingAt = text(one?.lookingAt, 200)
    const moment: ScenePhotoMoment = { key, description, ...(holding ? { holding } : {}), ...(lookingAt ? { lookingAt } : {}) }
    const outfit = one?.outfit
    if (raw.framing === undefined && key !== SCENE_READER_KEY &&
        (outfit === 'everyday' || outfit === 'swim' || outfit === 'pe')) {
      moment.outfit = outfit
    }
    people.push(moment)
    said.push(text(one?.position, 40))
  }
  keptPlaces(raw.engine, people, said)
  const savedFocus = record(raw.focus)
  const lead = text(savedFocus?.key, 160)
  const doing = text(savedFocus?.doing, 200)
  const lookingAt = text(savedFocus?.lookingAt, 200)
  const focus: ScenePhotoFocus = {
    ...(lead && doing && people.some(person => person.key === lead) ? { key: lead, doing } : {}),
    ...(lookingAt ? { lookingAt } : {})
  }
  const framing = AFTERMATH_FRAMINGS.find(one => one === raw.framing)
  if (raw.framing !== undefined && !framing) return
  const preset = raw.engine === 'sdxl' && (framing === 'pov' || framing === 'together')
    ? readAftermathPreset(raw.preset) : undefined
  const includesReader = people.some(person => person.key === SCENE_READER_KEY)
  // An aftermath photo has the reader in it exactly when it shows the two of them.
  if (framing && includesReader !== (framing === 'together')) return
  // Who posted it, kept while it names a character; out of the people, they took it.
  const poster = text(raw.poster, 160)
  const posterKept = poster && poster !== SCENE_READER_KEY ? poster : undefined
  const outside = posterKept !== undefined && !people.some(person => person.key === posterKept)
  const reader = includesReader ? record(raw.reader) : undefined
  const name = text(reader?.name, 160)
  const gender = reader?.gender
  const look = reader && parsePlayerLook({ schemaVersion: 1, locks: {}, ...record(reader.look) })
  if (includesReader && ((!framing && !outside && people.length < 2) || !name || (gender !== 'male' && gender !== 'female') || !look)) return
  const bare = framing !== undefined && reader?.bare === true
  const shot = SCENE_SHOTS.find(one => one === raw.shot)
  const frame = SCENE_FRAMES.find(one => one === raw.frame)
  return {
    ...(typeof raw.sceneSlot === 'number' && Number.isSafeInteger(raw.sceneSlot) ? { sceneSlot: raw.sceneSlot } : {}),
    engine: raw.engine, ...(place ? { place } : {}), people,
    ...(look && (gender === 'male' || gender === 'female') ? {
      reader: scenePhotoReader(name, gender, look, raw.engine, undefined, bare)
    } : {}),
    ...(framing ? { framing } : {}),
    ...(preset ? { preset } : {}),
    ...(Object.keys(focus).length ? { focus } : {}),
    ...(shot ? { shot } : {}),
    ...(posterKept ? { poster: posterKept } : {}),
    ...(frame ? { frame } : {}),
    ...(!framing && raw.classOutfit === 'pe' ? { classOutfit: 'pe' as const } : {})
  }
}

/**
 * Who a scene photo draws, in order: the people passed in, or, where the poster took it of the
 * others and is passed first only as the folder it is kept in, the others alone.
 */
export function scenePictured<T extends { charId: string }>(
  shot: ScenePhotoShot | undefined, people: readonly [T, ...T[]]
): T[] {
  const [first, ...rest] = people
  return shot?.poster === first.charId && !shot.people.some(person => person.key === first.charId) ? rest : [...people]
}

/** Nude body is read only for a bare reader, which only an explicit aftermath photo asks for. */
export function scenePhotoReader(
  name: string, gender: PhotoGender, look: PlayerLook, engine: PhotoEngine, clothes?: string, bare = false
): ScenePhotoReader {
  return {
    name, gender,
    look: {
      head: look.head, headAccessories: look.headAccessories, body: look.body, upperBody: clothes || look.upperBody,
      ...(!clothes && look.lowerBody ? { lowerBody: look.lowerBody } : {}),
      ...(bare && look.nudeBody ? { nudeBody: look.nudeBody } : {}),
      ...(engine === 'sdxl' && look.lora ? { lora: look.lora } : {})
    },
    ...(bare ? { bare: true as const } : {})
  }
}

/**
 * The reader's outfit is the one chosen for this scene, including at the gym or the pool. A bare
 * reader keeps it for the picture's tier to undress, with Nude body on the look and nothing
 * barred from the picture.
 */
export function sceneReaderPerson(reader: ScenePhotoReader): Character {
  const look = { ...emptyPlayerLook(), ...reader.look }
  const person = playerPerson({ ...look, upperBody: [look.upperBody, look.lowerBody].filter(Boolean).join(', ') },
    reader.gender, reader.name)
  const bare = reader.bare ? {
    baseAppearance: [...person.baseAppearance, ...(look.nudeBody ?? '').split(',').map(tag => tag.trim()).filter(Boolean)],
    negativeTags: []
  } : {}
  return { ...person, ...bare, charId: SCENE_READER_KEY, peOutfit: person.outfit, swimOutfit: person.outfit }
}

const BED_COVERS = /\b(?:under|beneath|between|in|wrapped in|tangled in)\s+(?:the |a |her |his |their )?(?:[a-z-]+ ){0,3}(?:bed ?)?(?:sheets?|duvet|blankets?|covers|comforter|quilt)\b/i
const NOTHING_ON = /\b(?:bare(?![- ](?:feet|foot|footed|arms?|legs?|shoulders?|hands?|back|skin))|naked|nude|nothing on|undressed|topless|shirtless)\b/i

/**
 * Scene posts keep the sprite outfit. Older posts use the caption and class.
 * Someone an aftermath moment has bare
 * under the covers, short of explicit, has their clothes left out and the sheet covers them; with
 * only them in the picture, the moment's place is theirs too.
 */
export function sceneDressed(person: Character, shot: ScenePhotoShot | undefined, tier: string): SceneDressedCharacter {
  const moment = shot?.people.find(one => one.key === person.charId)
  if (moment?.outfit) {
    const outfit = moment.outfit === 'swim' && tier === 'everyday' ? 'everyday' : moment.outfit
    return { ...person, sceneSet: sceneClothes(person, outfit) }
  }
  const named = photoNamedSet(person, moment?.description ?? '')
  if (named) return { ...person, sceneSet: named }
  if (shot?.classOutfit === 'pe' && person.peOutfit.length) return { ...person, sceneOutfit: person.peOutfit }
  if (!shot?.framing || tier === 'explicit') return person
  // Only words that are this person's alone undress them: a moment shared word for word with
  // another, or a place shared with someone, does not say which of them is bare.
  const own = shot.people.find(one => one.key === person.charId)?.description ?? ''
  const said = shot.people.length === 1 ? `${shot.place ?? ''} ${own}`
    : shot.people.some(one => one.key !== person.charId && one.description === own) ? '' : own
  if (!BED_COVERS.test(said) || !NOTHING_ON.test(said)) return person
  const { customOutfits: _custom, ...rest } = person
  return { ...rest, outfit: ['naked_sheet'], peOutfit: ['naked_sheet'], swimOutfit: ['naked_sheet'] }
}

/** The reader's clothes stay as chosen, unless an explicit aftermath photo leaves them to its tier. */
export function sceneFixedOutfit(shot: ScenePhotoShot | undefined): string | undefined {
  return shot?.reader && !shot.reader.bare ? SCENE_READER_KEY : undefined
}

export function sceneReaderHandle(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '')
}
