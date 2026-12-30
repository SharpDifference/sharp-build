import {
  characterInfo, completeStructured, currentRun, fileLatePost, isFeedContact, modIsOn, modOptionOn, ownsPostComments, promptFields, promptLines, runStale,
  type SlotSettled
} from '@vx/modkit/renderer'
import {
  affectionFor, areNpcFriends, globalSlotOf, charKeyOf, dispositionOf, npcPairOf, readerGenderOf, relationshipTagOf, type Character
} from '@vx/modkit/shared'
import { photoGroupLimit } from '../../shared/photoSwitches'
import { knownPhotoCompanion } from '../../shared/photoDuo'
import { planScenePost } from '../../shared/photoScenePlan'
import { genderOf } from '../../shared/photoGender'
import {
  ABOUT_READER_HEADING, checkScenePhoto, checkSceneText, sceneGroupKey, scenePostFormat, SCENE_READER_KEY, scenePhotoReader, scenePhotoRequest, sceneReaderHandle, sceneReaderPerson,
  sceneCallByCharKey, sceneClothes, sceneOutfitMemory, type SceneOutfit,
  type ScenePhotoCall, type ScenePhotoRosterPerson
} from '../../shared/photoScene'
import { garmentTags } from '../../shared/photoPrompt'
import { photoGame } from './photoGame'
import { groupsOnCooldown } from './photoGroup'
import { canSendPhotos, savePhotoState, savePhotoStateAwaitable } from './localPhotoStore'
import { prepareScenePostPhoto, startHeldPostPhoto, type PreparedPostPhoto } from './photoPost'
import { photoInvoke } from './photoInvoke'
import { currentPhotoConfiguration } from './photoConfiguration'
import { playerLookFilled } from '../../shared/photoPlayerLook'
import { loadOrRollPlayerLook } from './photoPortrait'
import { postPhoto } from './photoRecords'
import { PHOTO_FEATURE_ID } from '../../shared/photoDefinition'
import { POST_PHOTO_SCHEMA_FIELD, postCommentLines, postPhotoLines } from '../prompts/photoBrief'

type SceneFiling = { prepared?: PreparedPostPhoto }

/** The mod drawing comments that has characters post about the reader, read by its id only, and its option. */
const BUNNYFEEDS = 'bunnyfeeds'
const POSTS_ABOUT_YOU = 'posts-about-you'

/** Whether Bunnyfeeds draws the comments with its posts about the reader on. */
function postsAboutReaderOn(): boolean {
  return modIsOn(BUNNYFEEDS) && modOptionOn(BUNNYFEEDS, POSTS_ABOUT_YOU) && ownsPostComments(BUNNYFEEDS)
}

/** Only a post passed to fileLatePost by this store is a scene's post; one with no `prepared` is words only. */
export const sceneFilings = new WeakMap<object, SceneFiling>()
const requested = new WeakMap<object, Set<string>>()
const filingGroups = new WeakMap<object, Set<string>>()

const spriteMemory = sceneOutfitMemory()

export function rememberSceneOutfits(reply: Readonly<Record<string, unknown>>): void {
  spriteMemory.remember(currentRun(), reply)
}

export function takeSceneOutfits(): ReadonlyMap<string, SceneOutfit> {
  return spriteMemory.take(currentRun())
}

/** Each person's roster entry: names, look, clothes and how they stand with the reader and each other. */
export function sceneRoster(
  cast: readonly Character[], game: ReturnType<typeof photoGame>, outfits?: ReadonlyMap<string, SceneOutfit>
): ScenePhotoCall['roster'] {
  return Object.fromEntries(cast.map(person => {
    const id = person.charId
    const info = characterInfo(id)
    const relationships = Object.fromEntries(cast.filter(other => other.charId !== id).map(other => {
      const pair = npcPairOf(game.npcRelationships, id, other.charId)
      const relation = pair?.dating !== undefined ? 'partners'
        : areNpcFriends(game.npcRelationships, id, other.charId) ? 'friends'
        : pair?.ended !== undefined ? 'exes'
        : (pair?.affinity ?? 0) < 0 ? 'rivals' : 'acquaintances or just met'
      return [other.charId, relation]
    }))
    const entry: ScenePhotoRosterPerson = {
      firstName: person.firstName,
      lastName: person.lastName,
      gender: genderOf(person),
      handle: info?.handle,
      look: person.baseAppearance,
      clothes: garmentTags(sceneClothes(person, outfits?.get(id) ?? 'everyday')),
      toReader: info?.flags.isLover ? 'partner'
        : info?.brokeUpOn !== undefined ? 'ex'
        : info ? relationshipTagOf(info.flags, affectionFor(info, game.date, person)) : undefined,
      relationships
    }
    return [id, entry]
  }))
}

/** Whether a character is at least friends with the reader: a partner, or friendly or closer and not an ex. */
function readerFriend(person: Character, game: ReturnType<typeof photoGame>): boolean {
  const info = characterInfo(person.charId)
  if (!info) return false
  if (info.flags.isLover) return true
  if (info.brokeUpOn !== undefined) return false
  return ['friendly', 'trusted', 'devoted'].includes(dispositionOf(affectionFor(info, game.date, person)))
}

/**
 * The replies the scene's post asks for, as the mod drawing comments asks the slot's posts for
 * them, told that anyone in the scene may write it; none when no mod draws comments. Photo's own
 * picture lines are about the slot's posts and are left out.
 */
function sceneComments(posters: readonly Character[], scenePost: {
  request: AbortSignal; cast: readonly Character[]; date: number; aboutReader: boolean; readerCandidate: boolean
}): ScenePhotoCall['comments'] {
  if (ownsPostComments(PHOTO_FEATURE_ID)) {
    return { lines: postCommentLines(true), field: POST_PHOTO_SCHEMA_FIELD.comments }
  }
  const field = promptFields('slot-posts').comments
  if (!field) return
  const own = new Set([...postPhotoLines(true), ...postPhotoLines(false), ...postCommentLines(true), ...postCommentLines(false)])
  const context = { posters, scenePost }
  return { lines: promptLines('slot-posts', context).filter(line => !own.has(line)), field }
}

/** Plan a scene picture or, with Bunnyfeeds, a post about the reader in pictures or words. */
export function requestScenePhoto(
  { before, ledger, closingCast }: SlotSettled, sprites: ReadonlyMap<string, SceneOutfit>
): void {
  const photos = canSendPhotos()
  if (!closingCast.length || !before.playthroughId || (!photos && !postsAboutReaderOn())) return
  const summary = before.sceneSummary?.trim() || ledger?.summary?.trim()
  if (!summary) return
  const run = currentRun()
  const game = photoGame()
  const { date, time, playthroughId } = before
  const slot = `${date}:${time}`
  const slots = requested.get(run) ?? new Set<string>()
  if (slots.has(slot)) return
  slots.add(slot)
  requested.set(run, slots)

  const live = currentPhotoConfiguration()
  const config = live?.settings
  // The engine that draws, which falls back to SDXL when an Anima model is missing.
  const engine = live?.engine ?? 'sdxl'
  const limit = photoGroupLimit()
  const controller = new AbortController()
  const request = controller.signal
  void (async () => {
    const lookResult = photos && config?.[engine].readerInScenePhotos && limit > 1
      ? await loadOrRollPlayerLook(playthroughId, readerGenderOf(game.readerPronouns))
      : null
    if (runStale(run) || !modIsOn(PHOTO_FEATURE_ID)) return
    const look = lookResult?.ok && lookResult.data && playerLookFilled(lookResult.data) ? lookResult.data : null
    const gender = readerGenderOf(game.readerPronouns) ?? look?.drawAs
    const reader = look && gender ? scenePhotoReader(game.readerName, gender, look, engine) : null
    const cooldown = groupsOnCooldown(game, date)
    let plan = planScenePost({
      cast: closingCast.map(person => {
        const info = game.charInfo[person.charId]
        const sceneDates = (info?.feed ?? []).flatMap(post => {
          const bunny = post.ex?.[BUNNYFEEDS]?.data as { aboutReader?: unknown } | undefined
          return postPhoto.read(post)?.sceneShot || bunny?.aboutReader === true ? [post.date] : []
        })
        return {
          charId: person.charId, nameKnown: info?.nameKnown === true, contact: isFeedContact(info),
          readerFriend: readerFriend(person, game), lastPostDate: Math.max(...sceneDates)
        }
      }),
      relationships: game.npcRelationships,
      date,
      alreadyPosted: Object.values(game.charInfo).some(info => (info.feed ?? []).some(post => {
        const shot = postPhoto.read(post)?.sceneShot
        return shot && post.date >= date && shot.sceneSlot === globalSlotOf(date, time)
      })),
      cooldown,
      limit: Math.min(limit, photoGroupLimit()),
      photos: canSendPhotos(),
      anima: engine === 'anima',
      readerDrawn: reader !== null,
      postsAboutReader: postsAboutReaderOn()
    })
    if (!plan) return
    const poster = game.characters[plan.poster]
    if (!poster) return
    const comments = sceneComments([poster], {
      request, cast: closingCast, date, aboutReader: plan.aboutReader,
      readerCandidate: plan.candidates.includes(SCENE_READER_KEY)
    })
    const about = plan.aboutReader && comments?.lines.includes(ABOUT_READER_HEADING) === true
    if (plan.aboutReader && !about) {
      const format = scenePostFormat({ photos: canSendPhotos(), aboutReader: false })
      if (!format) return
      plan = { ...plan, aboutReader: false, format }
    }
    const ids = new Set([plan.poster, ...plan.candidates])
    const cast = closingCast.filter(person => ids.has(person.charId))
    const pe = before.sceneClass && before.classes[before.sceneClass]?.category === 'pe'
    const outfits = new Map<string, SceneOutfit>()
    for (const person of cast) {
      const key = charKeyOf(person.firstName, person.lastName)
      outfits.set(person.charId, sprites.get(key) ?? (pe && person.peOutfit.length ? 'pe' : 'everyday'))
    }
    const call: ScenePhotoCall = { engine, plan, summary, roster: sceneRoster(cast, game, outfits), cooldown, comments }
    if (reader && ids.has(SCENE_READER_KEY)) {
      const person = sceneReaderPerson(reader)
      call.roster = {
        ...call.roster,
        [SCENE_READER_KEY]: {
          firstName: reader.name, names: ['the reader', reader.name], reader: true,
          gender: reader.gender, handle: `@${sceneReaderHandle(reader.name)}`,
          look: person.baseAppearance, clothes: []
        }
      }
    }
    console.log(`[photo] scene post planned for ${poster.firstName}: ${plan.candidates.map(id =>
      id === SCENE_READER_KEY ? 'you' : game.characters[id]?.firstName ?? id).join(', ') || 'poster alone'}`)
    const named = sceneCallByCharKey(call)
    const sent = plan.format === 'text'
      ? await completeStructured<unknown>(PHOTO_FEATURE_ID, scenePhotoRequest(named.call))
      : await photoInvoke('scenePhoto', [named.call])
    if (!sent.ok || runStale(run) || !modIsOn(PHOTO_FEATURE_ID)) return
    const answer = { ...sent, data: named.answerById(sent.data) }
    const written = checkSceneText(answer.data, call)
    if (written) {
      if (!postsAboutReaderOn() || !photoGame().characters[written.poster]) return
      const post = {
        char: charKeyOf(poster.firstName, poster.lastName), text: written.caption,
        ...(written.comments ? { comments: written.comments } : {}),
        photoScenePost: true, scenePostRequest: request, aboutReader: true
      }
      sceneFilings.set(post, {})
      await fileLatePost(post)
      if (!runStale(run)) void savePhotoStateAwaitable(run)
      return
    }
    if (plan.format === 'text') {
      const saidPost = (answer.data as { post?: unknown } | null)?.post === true
      console.log(saidPost ? '[photo] the scene post in words had no valid caption' : '[photo] no scene post: the scene stays off the feed')
      return
    }
    if (!canSendPhotos() || (about && !postsAboutReaderOn())) return
    if ((answer.data as { photo?: unknown } | null)?.photo !== true) {
      console.log('[photo] no scene post: the scene stays off the feed')
      return
    }
    const live = photoGame()
    const picked = checkScenePhoto(answer.data, {
      ...call, cooldown: groupsOnCooldown(live, date),
      plan: { ...plan, limit: Math.min(plan.limit, photoGroupLimit()) }
    }, reason => console.log(`[photo] the scene photo was turned down: ${reason}`),
      key => knownPhotoCompanion(live.npcRelationships, poster.charId, key, live.charInfo[key]?.nameKnown))
    if (!picked) return
    picked.shot.sceneSlot = globalSlotOf(date, time)
    for (const moment of picked.shot.people) {
      const outfit = outfits.get(moment.key)
      if (outfit) moment.outfit = outfit
    }
    if (reader && look && picked.shot.people.some(person => person.key === SCENE_READER_KEY)) {
      picked.shot.reader = scenePhotoReader(reader.name, reader.gender, look, engine, picked.readerClothes)
    }
    if (!live.characters[picked.poster]) return
    // The poster is of the group whether in the picture or taking it.
    const group = [...new Set([picked.poster, ...picked.shot.people.map(person => person.key)])]
    const key = sceneGroupKey(group)
    const groups = filingGroups.get(run) ?? new Set<string>()
    if (group.length > 1 && groups.has(key)) return
    filingGroups.set(run, groups)
    if (group.length > 1) groups.add(key)
    try {
      const prepared = await prepareScenePostPhoto(poster, picked.shot)
      if (!prepared || runStale(run) || !canSendPhotos() || (about && !postsAboutReaderOn())) return
      // The comments are filed by the mod drawing them; "image" tells it the post has a picture.
      const post = {
        char: charKeyOf(poster.firstName, poster.lastName),
        text: picked.caption,
        photoScenePost: true,
        scenePostRequest: request,
        photoScenePeople: picked.shot.people.map(one => one.key),
        image: picked.shot.place || 'a photo from the scene',
        ...(picked.comments ? { comments: picked.comments } : {}),
        ...(about ? { aboutReader: true } : {})
      }
      sceneFilings.set(post, { prepared })
      await fileLatePost(post)
      if (runStale(run)) return
      const filed = characterInfo(picked.poster)?.feed?.find(entry => postPhoto.read(entry)?.file === prepared.file)
      if (!filed) return
      const pictured = picked.shot.people.map(person =>
        person.key === SCENE_READER_KEY ? 'you' : live.characters[person.key]?.firstName ?? person.key)
      console.log(`[photo] ${poster.firstName}'s scene photo this slot (${picked.shot.shot ?? 'candid'}): ${pictured.join(', ')}`)
      savePhotoState()
      startHeldPostPhoto(filed.id)
    } finally {
      groups.delete(key)
    }
  })().catch(error => console.warn('[photo] the after-scene photo failed:', error)).finally(() => controller.abort())
}
