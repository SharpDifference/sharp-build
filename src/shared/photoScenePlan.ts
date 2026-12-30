import type { NpcRelationshipMap } from '@vx/modkit/shared'
import { areNpcEnemies, POSTER_COOLDOWN_DAYS, knownPhotoCompanion, largestPhotoCompanions, shuffledPhotoPeople } from './photoDuo'
import { SCENE_READER_KEY, sceneGroupKey, scenePostFormat } from './photoScene'

export interface ScenePostPlan {
  format: 'photo' | 'text'
  poster: string
  candidates: string[]
  limit: number
  aboutReader: boolean
}

interface ScenePostPerson {
  charId: string
  nameKnown: boolean
  contact: boolean
  readerFriend: boolean
  lastPostDate?: number
}

export interface ScenePostInput {
  cast: readonly ScenePostPerson[]
  relationships: NpcRelationshipMap
  date: number
  alreadyPosted: boolean
  cooldown: readonly (readonly string[])[]
  limit: number
  photos: boolean
  /** Anima draws the scene's whole cast with the reader, not only the poster's friends. */
  anima: boolean
  readerDrawn: boolean
  postsAboutReader: boolean
}

/** Chooses who posts and who may appear. The scene recap still decides whether there is a post. */
export function planScenePost(input: ScenePostInput, rand = Math.random): ScenePostPlan | null {
  if (input.alreadyPosted) return null
  const eligible = input.cast.filter(person => person.nameKnown && person.contact)
  if (!eligible.length) return null
  const rested = eligible.filter(person => person.lastPostDate === undefined ||
    person.lastPostDate <= input.date - POSTER_COOLDOWN_DAYS)
  const posters = rested.length ? rested : eligible
  const poster = posters[Math.floor(rand() * posters.length)]
  const readerIn = input.photos && input.limit > 1 && input.readerDrawn && poster.readerFriend
  const friends = () => shuffledPhotoPeople(input.cast.filter(person =>
    knownPhotoCompanion(input.relationships, poster.charId, person.charId, person.nameKnown)), rand)
    .map(person => person.charId)
  const expanded = readerIn && input.anima
  const pool = expanded ? sceneCastBesideReader(input, poster.charId, rand) : friends()
  if (readerIn) pool.unshift(SCENE_READER_KEY)
  const cooldown = new Set(input.cooldown.map(sceneGroupKey))
  // Even a solo shot can be of one companion, taken by the poster from outside the frame.
  const available = (ids: string[]) => largestPhotoCompanions(ids, Math.max(1, input.limit - 1),
    group => cooldown.has(sceneGroupKey([poster.charId, ...group])))
  let candidates = available(pool)
  if (expanded && !candidates.includes(SCENE_READER_KEY)) candidates = available(friends())
  const aboutReader = input.postsAboutReader && poster.readerFriend
  const format = scenePostFormat({
    photos: input.photos && (!aboutReader || candidates.includes(SCENE_READER_KEY)),
    aboutReader,
    groupSize: 1 + candidates.length
  }, rand)
  return format ? { format, poster: poster.charId, candidates, limit: input.limit, aboutReader } : null
}

/**
 * With the reader in an Anima picture, everyone in the scene whose name the reader knows may be in
 * it with the poster, friends or not, in a random order; anyone who is enemies with somebody
 * already in is left out.
 */
function sceneCastBesideReader(input: ScenePostInput, posterId: string, rand: () => number): string[] {
  const chosen = [posterId]
  for (const person of shuffledPhotoPeople(input.cast, rand)) {
    if (person.charId === posterId || !person.nameKnown) continue
    if (chosen.some(id => areNpcEnemies(input.relationships, id, person.charId))) continue
    chosen.push(person.charId)
  }
  return chosen.slice(1)
}
