import {
  affectionFor,
  charKeyOf,
  dispositionOf,
  fallbackHandleOf,
  globalSlotOf,
  modById,
  type Character,
  type CharInfo,
  type PostComment,
  type SocialPost
} from '@vx/modkit/shared'
import {
  completeStructured,
  currentRun,
  fileLatePost,
  lessNsfwText,
  modIsOn,
  modOptionOn,
  ownsPostComments,
  postVisible,
  readerPromptText,
  runStale,
  SETTING,
  type PostFiling,
  type SlotSettled
} from '@vx/modkit/renderer'
import { BUNNYFEEDS, MAX_POSTER_REPLIES, photoFilesAboutPosts, type HeldFeedMemory } from '../../shared/bunnyfeeds'
import {
  ABOUT_COOLDOWN_DAYS,
  ABOUT_POST_CHANCE,
  castOnCooldown,
  convertTags,
  feedReaderHandle,
  hurtStakeholders,
  keepAboutComments,
  nextAboutPoster,
  answeredComments,
  planAboutThread,
  READER_TAG,
  type AboutThread
} from '../../shared/bunnyfeedsAbout'
import { followingOf, planCrowd } from '../../shared/bunnyfeedsCrowd'
import {
  aboutMemory,
  aboutPostLines,
  buildAboutPostPrompt,
  type AboutPostPlan
} from '../prompts/bunnyfeedsPrompt'
import { commentData, postData, readerHistory, readerInScenePicture, visibleFeedComments } from './bunnyfeedsData'
import { orderedFeedMemories } from './bunnyfeedsMemory'
import { readBunnyfeedsContext, type BunnyfeedsContext } from './bunnyfeedsReadContext'
import { dressFeedComments, replierOf, tieOf, type WrittenComment } from './bunnyfeedsReplies'
import { saveThreads } from './bunnyfeedsThreads'

/** Posts about the reader after a scene: who posts, the thread planned under it, and filing it. */

/** The option that has characters post about the reader. */
export const ABOUT_OPTION = 'posts-about-you'

/** The mod that puts pictures on posts and owns the scene's post while it is on, read by its id only. */
const PHOTO_FEATURE = 'photo-feature'

/** Whether posts about the reader are on: Bunnyfeeds draws the comments and its option is on. */
export function aboutOn(): boolean {
  return modIsOn(BUNNYFEEDS) && modOptionOn(BUNNYFEEDS, ABOUT_OPTION) && ownsPostComments(BUNNYFEEDS)
}

/** Photo is on and files posts about the reader itself, so a scene's post about him is Photo's. */
export function photoTakesAboutPosts(): boolean {
  return modIsOn(PHOTO_FEATURE) && photoFilesAboutPosts(modById(PHOTO_FEATURE)?.version)
}

/** Photo is on but older than posts about the reader: whatever it files would lose what marks them. */
export function photoBeforeAboutPosts(): boolean {
  return modIsOn(PHOTO_FEATURE) && !photoFilesAboutPosts(modById(PHOTO_FEATURE)?.version)
}

/** One plan, waiting for the post it was made for. */
interface AboutPlan {
  thread: AboutThread
  /** Followers rolled for her post, used when no character comments. */
  crowd: { words: number; picture: number }
  /** The game it was planned in. */
  run: object
  /** The global slot it was planned in. */
  at: number
  standalone?: AbortSignal
  /** The scene's day and everyone who was there. */
  date: number
  cast: string[]
}

/** Plans waiting for a reply, by request or by poster for older callers. */
const plans = new Map<string | AbortSignal, AboutPlan>()

/** How many slots an older caller’s plan may wait without a request to cancel. */
const PLAN_SLOTS = 2

/** Whether she may post about the reader: his lover, or friendly or closer and not an ex. */
export function mayPostAbout(character: Character, info: CharInfo | undefined, date: number): boolean {
  if (!info) return false
  if (info.flags.isLover) return true
  if (info.brokeUpOn !== undefined) return false
  return ['friendly', 'trusted', 'devoted'].includes(dispositionOf(affectionFor(info, date, character)))
}


/** The feeds of everyone the game holds, for who has posted about the reader. */
function feedsOf(game: BunnyfeedsContext): Array<{ charId: string; posts: readonly SocialPost[] }> {
  return Object.keys(game.charInfo).map(charId => ({ charId, posts: game.charInfo[charId]?.feed ?? [] }))
}

/** Reads the scene's cooldown once for either today's planned poster or a standalone post. */
function aboutPlanning(posters: readonly Character[], date?: number) {
  const game = readBunnyfeedsContext()
  const now = globalSlotOf(game.date, game.time)
  for (const [key, plan] of plans) {
    if (runStale(plan.run) || (typeof key === 'string' && plan.at < now - PLAN_SLOTS)) plans.delete(key)
  }
  const cast = posters.map(one => one.charId)
  const history = readerHistory(feedsOf(game))
  const sceneDate = date ?? game.date
  const pending = [...plans.values()].map(plan => ({ date: plan.date, cast: plan.cast }))
  if (castOnCooldown([...history.casts, ...pending], cast, sceneDate, ABOUT_COOLDOWN_DAYS)) return null
  return { game, now, cast, history, sceneDate }
}

/** Bunnyfeeds on its own still rotates among the eligible people in the scene. */
export function planStandaloneAboutPost(posters: readonly Character[], standalone?: AbortSignal): AboutPostPlan | null {
  const current = aboutPlanning(posters)
  if (!current) return null
  const { game, history } = current
  const eligible = posters.filter(one => game.chars.includes(one.charId) && !plans.has(one.charId) &&
    mayPostAbout(one, game.charInfo[one.charId], game.date))
  const posterId = nextAboutPoster(eligible.map(one => one.charId), history.lastPosted)
  const poster = posterId ? game.characters[posterId] : undefined
  return poster ? prepareAboutPlan(current, poster, poster.charId, standalone) : null
}

/** Plans the chosen poster's thread for this request alone. */
export function planAboutPost(
  poster: Character, cast: readonly Character[], request: AbortSignal, date: number
): AboutPostPlan | null {
  const current = aboutPlanning(cast, date)
  if (!current || request.aborted || !current.cast.includes(poster.charId) ||
    !mayPostAbout(poster, current.game.charInfo[poster.charId], current.game.date)) return null
  request.addEventListener('abort', () => plans.delete(request), { once: true })
  return prepareAboutPlan(current, poster, request)
}

function prepareAboutPlan(
  { game, cast, now, sceneDate }: NonNullable<ReturnType<typeof aboutPlanning>>,
  poster: Character, key: string | AbortSignal, standalone?: AbortSignal
): AboutPostPlan {
  const posterId = poster.charId
  const ties = game.chars.flatMap(charId => {
    const character = game.characters[charId]
    return character && charId !== posterId ? [tieOf(character, game.charInfo[charId], game.date)] : []
  })
  const thread = planAboutThread({
    posterId, ties, relationships: game.npcRelationships
  })
  const crowd = planCrowd(followingOf(game.playthroughId, posterId, poster))
  plans.set(key, { thread, crowd, standalone, run: currentRun(), at: now, date: sceneDate, cast })
  return promptPlanOf(game, posterId, thread, crowd)
}

/** The plan as the prompt describes it. */
function promptPlanOf(
  game: BunnyfeedsContext, posterId: string, thread: AboutThread, crowd: AboutPlan['crowd']
): AboutPostPlan {
  const poster = game.characters[posterId]!
  const keyOf = (charId: string): string => {
    const one = game.characters[charId]
    return one ? charKeyOf(one.firstName, one.lastName) : charId
  }
  const tagged = new Map(thread.stakeholders.flatMap(one => (one.taggedBy ? [[one.taggedBy, one.charId]] : [])))
  const voices = thread.stakeholders.flatMap(one => {
    const replier = replierOf(one.charId, posterId, game.npcRelationships)
    if (!replier) return []
    const target = tagged.get(one.charId)
    return [{
      character: replier.character,
      charKey: replier.charKey,
      info: replier.info,
      standing: replier.standing,
      ...(replier.romance ? { romance: replier.romance } : {}),
      jealous: one.jealous,
      cheated: one.cheated,
      ...(one.taggedBy ? { taggedByKey: keyOf(one.taggedBy) } : {}),
      ...(target && game.characters[target] ? { wouldTag: game.characters[target]!.firstName } : {})
    }]
  })
  const followers = thread.followers === null ? crowd : { words: thread.followers, picture: thread.followers }
  return {
    poster: { character: poster, charKey: keyOf(posterId), info: game.charInfo[posterId] },
    voices,
    followers,
    date: game.date,
    readerPronouns: game.readerPronouns
  }
}

/** The lines for the engine’s chosen poster, when the scene can have an about-reader post. */
export function aboutLinesFor(poster: Character, cast: readonly Character[], request: AbortSignal, date: number): string[] {
  const plan = planAboutPost(poster, cast, request, date)
  return plan ? aboutPostLines(plan, false) : []
}

/** The older Photo call only names a cast, leaving Bunnyfeeds to choose. */
export function legacyAboutLinesFor(posters: readonly Character[]): string[] {
  const plan = planStandaloneAboutPost(posters)
  return plan ? aboutPostLines(plan) : []
}

/** Takes the plan waiting for her post, if it belongs to the game being played. */
function takeAboutPlan(filing: PostFiling): AboutPlan | undefined {
  const request = filing.reply.scenePostRequest
  const key = request instanceof AbortSignal ? request : filing.charId
  const plan = plans.get(key)
  if (plan?.thread.posterId !== filing.charId || plan.standalone !== filing.reply.standaloneRequest) return undefined
  plans.delete(key)
  return plan && !runStale(plan.run) ? plan : undefined
}

/** Forgets every waiting plan, as a game is entered. */
export function forgetAboutPlans(): void {
  plans.clear()
}

/** Each character's key, with the charId and handle a tag on them turns into. */
export function peopleByKey(game: BunnyfeedsContext): Record<string, { charId: string; handle: string }> {
  const people: Record<string, { charId: string; handle: string }> = Object.create(null)
  for (const [key, charId] of Object.entries(game.charKeyToId)) {
    const character = game.characters[charId]
    if (!character) continue
    people[key] = {
      charId,
      handle: game.charInfo[charId]?.handle ?? fallbackHandleOf(character.firstName, character.lastName)
    }
  }
  return people
}

/** The replies the call wrote, each signed by the character its "from" names, or a follower. */
function writtenAbout(raw: unknown, game: BunnyfeedsContext): WrittenComment[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((one): WrittenComment[] => {
    if (!one || typeof one !== 'object') return []
    const { from, text } = one as { from?: unknown; text?: unknown }
    if (typeof text !== 'string' || !text.trim()) return []
    const key = typeof from === 'string' ? from.trim().toLowerCase() : ''
    const charId = key ? game.charKeyToId[key] : undefined
    return [{ ...(charId ? { charId } : {}), text: text.trim() }]
  })
}

/**
 * Files a post the call for one about the reader wrote: her tags made handles, the comments kept
 * that the plan let in, the hurt among them remembering it, and the post marked as about him.
 * A post whose poster was not planned for is filed as any other, its tags made handles all the same.
 */
export function fileAboutPost(filing: PostFiling): boolean {
  const reply = filing.reply as { aboutReader?: unknown; comments?: unknown; image?: unknown }
  if (reply.aboutReader !== true) return false
  const game = readBunnyfeedsContext()
  console.log(`[bunnyfeeds] ${game.characters[filing.charId]?.firstName ?? filing.charId} posted about you`)
  const people = peopleByKey(game)
  const readerHandle = feedReaderHandle(game.playerFirstName)
  const post = convertTags(filing.post.text, people, readerHandle)
  if (readerInScenePicture(filing) && !post.tags.includes(READER_TAG)) post.tags.push(READER_TAG)
  const plan = takeAboutPlan(filing)
  // Photo stamps a picture when it comes out on the feed.
  const picture = typeof reply.image === 'string' && reply.image.trim() !== ''
  const release = picture ? {} : { outAt: Date.now() }
  if (!plan) {
    filing.post = postData.with({ ...filing.post, text: post.text }, { ...postData.read(filing.post), ...release })
    return false
  }
  const thread = plan.thread.followers === null
    ? { ...plan.thread, followers: plan.crowd[picture ? 'picture' : 'words'] }
    : plan.thread
  const written = writtenAbout(reply.comments, game).map(one => ({
    ...one, ...convertTags(one.text, people, readerHandle)
  }))
  const kept = keepAboutComments(written, thread, MAX_POSTER_REPLIES)
  const answered = answeredComments(kept)
  // A nested reply is shown under the tag of the comment it answers, so its own opening tag goes.
  const dressed = dressFeedComments(kept.map((one, index) =>
    answered[index] === null ? one : { ...one, text: one.text.replace(/^@\S+\s*/, '') || one.text }))
  const comments = dressed.map((comment, index) => {
    const to = answered[index]
    return to === null ? comment : commentData.with(comment, { ...commentData.read(comment), replyTo: dressed[to].id })
  })
  const firstSaid = new Map<string, PostComment>()
  for (const comment of comments) {
    const charId = commentData.read(comment).charId
    if (charId && !firstSaid.has(charId)) firstSaid.set(charId, comment)
  }
  const poster = game.characters[filing.charId]
  const held: HeldFeedMemory[] = poster
    ? hurtStakeholders(plan.thread, new Set(firstSaid.keys())).map(one => ({
      charId: one.charId,
      // Due once her comment shows, and no sooner than the next slot.
      at: Math.max(globalSlotOf(game.date, game.time) + 1, firstSaid.get(one.charId)?.at ?? 0),
      type: 'disliked',
      ...aboutMemory(one.cheated, poster.firstName),
      posterId: filing.charId
    }))
    : []
  filing.post = postData.with({
    ...filing.post,
    text: post.text,
    ...(comments.length > 0 ? { comments } : {})
  }, {
    aboutReader: true,
    cast: plan.cast,
    ...(plan.thread.stakeholders.length ? { stakeholders: plan.thread.stakeholders.map(one => one.charId) } : {}),
    ...(post.tags.length ? { tags: post.tags } : {}),
    ...(post.tags.includes(READER_TAG) ? { taggedLate: true as const } : {}),
    ...(held.length ? { heldMemories: orderedFeedMemories(game, held) } : {}),
    ...release
  })
  return true
}

/** The scenes a post about the reader has been asked for, by game, so a slot asks once. */
const asked = new WeakMap<object, Set<string>>()

/**
 * After a scene with others in it, while Photo Feature is off and so not asking for the scene's
 * post itself: sometimes, one of them posts about the reader, words only, with the thread code
 * planned under it.
 */
export function requestAboutPost({ before, ledger, closingCast, lateNight }: SlotSettled): void {
  if (!aboutOn() || photoTakesAboutPosts() || lateNight) return
  if (!closingCast.length || !before.playthroughId) return
  const summary = before.sceneSummary?.trim() || ledger?.summary?.trim()
  if (!summary) return
  const run = currentRun()
  const slot = `${before.date}:${before.time}`
  const slots = asked.get(run) ?? new Set<string>()
  if (slots.has(slot)) return
  slots.add(slot)
  asked.set(run, slots)
  if (Math.random() >= ABOUT_POST_CHANCE) return
  const standalone = new AbortController().signal
  const plan = planStandaloneAboutPost(closingCast, standalone)
  if (!plan) return
  const posterId = plan.poster.character.charId
  const game = readBunnyfeedsContext()
  const request = buildAboutPostPrompt({
    playthroughId: game.playthroughId ?? 'unsaved',
    readerPronouns: game.readerPronouns,
    lessNsfwText: lessNsfwText(),
    summary,
    cast: closingCast.map(one => ({ name: one.firstName, charKey: charKeyOf(one.firstName, one.lastName) })),
    plan
  }, SETTING, readerPromptText() ?? '')
  void (async () => {
    try {
      const answer = await completeStructured<{ post?: unknown; text?: unknown; comments?: unknown }>(
        BUNNYFEEDS, request, { group: 'about' })
      const pending = plans.get(posterId)
      if (runStale(run) || pending?.standalone !== standalone) return
      if (!answer.ok) {
        console.warn('[bunnyfeeds] no post about the reader:', answer.error.message)
        return
      }
      const live = readBunnyfeedsContext()
      if (pending.at < globalSlotOf(live.date, live.time) - PLAN_SLOTS ||
        answer.data.post !== true || !aboutOn() || photoTakesAboutPosts()) return
      const text = typeof answer.data.text === 'string' ? answer.data.text.trim() : ''
      if (!text) return
      await fileLatePost({
        char: plan.poster.charKey, text, comments: answer.data.comments, aboutReader: true,
        standaloneRequest: standalone
      } as { char: string; text: string })
      saveThreads(run)
    } finally {
      if (plans.get(posterId)?.standalone === standalone) plans.delete(posterId)
    }
  })().catch(error => console.warn('[bunnyfeeds] the post about the reader failed:', error))
}

/** Her comments under other people's posts about the reader that everyone can see, newest last. */
export function aboutCommentsBy(charId: string, limit: number): Array<{ posterId: string; post: SocialPost; comment: PostComment }> {
  const game = readBunnyfeedsContext()
  const now = globalSlotOf(game.date, game.time)
  return Object.entries(game.charInfo).flatMap(([posterId, info]) =>
    posterId === charId ? [] : (info.feed ?? []).flatMap(post => {
      if (!postVisible(post) || !postData.read(post).aboutReader) return []
      const said = visibleFeedComments(post.comments, now, game.heldSlot)
        .filter(one => commentData.read(one).charId === charId)
      return said.map(comment => ({ posterId, post, comment }))
    })
  ).sort((a, b) => a.comment.at - b.comment.at).slice(-limit)
}
