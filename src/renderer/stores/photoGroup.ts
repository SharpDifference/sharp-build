import { fillPronouns, genderOf } from '../../shared/photoGender'
import { photoCompanionIds } from '../../shared/photoTypes'
import { saveField } from '@vx/modkit/renderer'
import { PHOTO_FEATURE_ID } from '../../shared/photoDefinition'
import { postPhoto } from './photoRecords'
import { type Character, type StructuredRequest, type TimeSlot } from '@vx/modkit/shared'
import {
  canSharePhoto,
  GROUP_COOLDOWN_DAYS,
  knownPhotoCompanion,
  largestPhotoCompanions,
  shuffledPhotoPeople
} from '../../shared/photoDuo'
import { animaGroupsOn, photoGroupLimit } from '../../shared/photoSwitches'
import { photoPersonLabels } from '../../shared/photoPrompt'
import { photoGame } from './photoGame'
import { canSendPhotos } from './localPhotoStore'
import { sceneGroupKey } from '../../shared/photoScene'

/** Recent sets from either source, including old posts with a single companion field. */
export function groupsOnCooldown(game: ReturnType<typeof photoGame>, date: number): string[][] {
  const since = date - GROUP_COOLDOWN_DAYS
  const groups = new Map<string, string[]>()
  for (const [poster, info] of Object.entries(game.charInfo)) {
    for (const post of info.feed ?? []) {
      if (post.date <= since) continue
      const keys = [...new Set([poster, ...photoCompanionIds(postPhoto.read(post))])]
      if (keys.length > 1) groups.set(sceneGroupKey(keys), keys)
    }
  }
  return [...groups.values()]
}

/** The picture choices that travel with a banked opening. An empty list is a solo picture. */
interface OpeningPictures {
  date: number
  time: TimeSlot
  pictures: Record<string, string[]>
}

export const openingPictures = saveField<OpeningPictures | null>(PHOTO_FEATURE_ID, {
  empty: null,
  normalize: stored => {
    const value = stored as Partial<OpeningPictures> | null
    if (!value || !Number.isSafeInteger(value.date) || (value.time !== 0 && value.time !== 1) ||
      !value.pictures || typeof value.pictures !== 'object' || Array.isArray(value.pictures)) return null
    const pictures = Object.fromEntries(Object.entries(value.pictures).filter(([, ids]) =>
      Array.isArray(ids) && ids.every(id => typeof id === 'string')))
    return { date: value.date!, time: value.time, pictures }
  }
})

/** One poster as the slot's opening is given it, with whoever it places them with. */
interface FeedPoster {
  character: Character
  charKey: string
  whereabouts?: { companions: { knownNames: readonly string[] } }
}

/**
 * Who this poster is with right now that a picture could show: somebody the slot's opening names
 * beside them, whose name the reader knows, and who is their friend or partner.
 */
function companionsFor(poster: FeedPoster, count: number): Character[] {
  const names = poster.whereabouts?.companions.knownNames ?? []
  if (names.length === 0) return []
  const game = photoGame()
  const { characters, charInfo, npcRelationships } = game
  const known = Object.values(characters).filter(one => charInfo[one.charId]?.nameKnown === true)
  const friends = known.filter(one =>
    names.includes(one.firstName) &&
    !known.some(other => other.charId !== one.charId && other.firstName === one.firstName) &&
    knownPhotoCompanion(npcRelationships, poster.character.charId, one.charId, charInfo[one.charId]?.nameKnown)
  )
  // The largest group that has not posted within the cooldown, its members in a random order.
  const pool = shuffledPhotoPeople(friends)
  const cooldown = new Set(groupsOnCooldown(game, game.date).map(sceneGroupKey))
  return largestPhotoCompanions(pool, count, group =>
    cooldown.has(sceneGroupKey([poster.character.charId, ...group.map(person => person.charId)])))
}

/**
 * How a group photo drawn with Anima is described: the place, then one sentence for each person,
 * named by the look its prompt gives them, so each one's pose stays with their own look.
 */
function animaGroupImage(people: readonly Character[]): string {
  const labels = photoPersonLabels(people)
  const who = people.map((person, index) => `"the ${labels[index]}" for ${person.firstName}`).join(', ')
  return `describes the photograph in a few full sentences. The first says where they are, the light and the shot: from the waist up, or head to toe when they are doing something together. Then one sentence for each of them, starting with who it is: ${who}. It says where they are beside the others, how they stand or sit, what their hands are doing and the look on their face. Each has their own pose, the way friends pose together: one might flash a peace sign while another laughs. A hand that holds something makes no gesture. In a selfie, say which of them holds the camera out; nobody else reaches for it. They wear "their everyday clothes", "their PE kit" for sport or the gym, or "their swimsuits" at a pool or a beach, rather than what each one wears. Never a name and never a count of people.`
}

/** The entry for a picture of a poster and the friend they are with. */
function duoPictureLine(poster: Character, friend: Character): string {
  return fillPronouns(
    `{Their} post is a picture of {them} and {their} friend ${friend.firstName}, who {they} is with right now, so it carries an "image". Describe a natural waist-up photo of the two of them together. Keep their heads well apart, with their faces and hair clearly separated. Let their poses, expressions and gestures reflect their personalities, relationship, surroundings and current activity. Say "in their everyday clothes", "in their PE kit" for sport or the gym, or "in their swimsuits" only at a pool or beach, rather than what each one wears. Write their actions as "{their} … while {their} friend …". A hand that holds something makes no gesture. It can be a photo somebody took of them, or a selfie {they} holds out at arm's length, whichever fits the moment. Say "{them} and {their} friend", never ${friend.firstName}'s name.`,
    genderOf(poster)
  )
}

/**
 * The slot's feed pictures, decided by the game rather than the model, which pictured girls
 * posting selfies and boys posting words: one post carries a picture of its poster with a friend
 * they are with right now, and one other a picture of its poster alone. Without such a pair, both
 * are pictures alone. Every other post is just words. Told to the slot's opening call.
 */
export function withFeedPicturesRequest(
  request: StructuredRequest,
  input: { posters: readonly FeedPoster[]; date: number; time: TimeSlot }
): StructuredRequest {
  if (!photoGame().playthroughId) return request
  const { date, time } = input
  if (!canSendPhotos() || input.posters.length === 0) {
    openingPictures.set({ date, time, pictures: {} })
    return request
  }
  const order = shuffledPhotoPeople(input.posters)
  let group: { poster: FeedPoster; companions: Character[] } | null = null
  const limit = photoGroupLimit()
  // The poster with the most friends beside them takes the slot's one group picture.
  if (limit > 1) {
    for (const poster of order) {
      const companions = companionsFor(poster, limit - 1)
      if (companions.length > (group?.companions.length ?? 0)) group = { poster, companions }
    }
  }
  const alone = order
    .filter(poster => poster !== group?.poster)
    .slice(0, group ? 1 : 2)
  const pictures = Object.fromEntries(alone.map(({ character }) => [character.charId, [] as string[]]))
  if (group) pictures[group.poster.character.charId] = group.companions.map(person => person.charId)
  openingPictures.set({ date, time, pictures })
  if (group) {
    console.log(`[photo] ${group.poster.character.firstName}'s post this slot is a picture with ${group.companions.map(person => person.firstName).join(', ')}`)
  }
  if (alone.length > 0) {
    console.log(
      `[photo] a picture alone this slot: ${alone.map((one) => one.character.firstName).join(', ')}`
    )
  }
  const block = [
    'FEED PICTURES',
    ...(group ? [`- ${group.poster.charKey}: ${animaGroupsOn()
      ? `The post is a picture of the poster with ${group.companions.map(person => person.firstName).join(', ')}, who they are with right now, so it carries an "image" that ${animaGroupImage([group.poster.character, ...group.companions])}`
      : group.companions.length === 1
      ? duoPictureLine(group.poster.character, group.companions[0])
      : `The post's "image" describes a photo of the poster with ${group.companions.map(person => person.firstName).join(', ')}, side by side from the waist up, in everyday clothes or swimwear. Give each person their own pose.`}`] : []),
    ...alone.map(({ character, charKey }) =>
      fillPronouns(
        `- ${charKey}: {their} post carries a picture of {them} alone: describe it in "image".`,
        genderOf(character)
      )
    ),
    'Every other post is just words: leave its "image" empty.',
    ''
  ].join('\n')
  const at = request.user.lastIndexOf('YOUR TURN')
  const user =
    at >= 0
      ? `${request.user.slice(0, at)}${block}\n${request.user.slice(at)}`
      : `${request.user}\n\n${block}`
  return { ...request, user }
}

/** Undefined for older openings without a plan, null for a post planned as words. */
export function feedPictureFor(charId: string, date: number, time: TimeSlot): string[] | null | undefined {
  const plan = openingPictures.read()
  if (plan?.date !== date || plan.time !== time) return undefined
  if (!Object.hasOwn(plan.pictures, charId)) return null
  const { npcRelationships } = photoGame()
  return plan.pictures[charId].filter(id => canSharePhoto(npcRelationships, charId, id))
}

/** The companions rolled for this poster's picture this slot, by charId. */
export function feedCompanionsFor(charId: string): string[] {
  const { date, time } = photoGame()
  return feedPictureFor(charId, date, time) ?? []
}
