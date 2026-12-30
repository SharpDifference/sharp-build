import {
  type PostComment,
  type SocialPost,
  type StructuredRequest,
  messageOf,
  globalSlotOf,
  charKeyOf
} from '@vx/modkit/shared'
import {
  BUNNYFEEDS,
  BUNNY_MEMORY_TYPES as MEMORY_TYPES,
  type FeedThreadsResponse,
  type HeldFeedMemory,
  type ThreadWork
} from '../../shared/bunnyfeeds'
import {
  ADDRESSED_FOLLOWER_CHANCE,
  ADDRESSED_GIRL_CHANCE,
  followerChance,
  followingOf
} from '../../shared/bunnyfeedsCrowd'
import {
  buildFeedThreadsPrompt,
  type FeedThread,
  type ThreadLine
} from '../prompts/bunnyfeedsPrompt'
import {
  drawFeedHandles,
  drawFeedEmoji,
  FEED_EMOJI,
  FEED_HANDLE_POOL,
  SETTING,
  hasTexted,
  retrySilently,
  completeStructured,
  cancelCalls,
  modState,
  currentRun,
  runStale,
  saveChanges,
  addPostComments,
  ownsPostComments,
  lessNsfwText,
  readerPromptText
} from '@vx/modkit/renderer'
import { resetDeliveries, setDelivery } from './bunnyfeedsVisit'
import { joiningFriendOf, replierOf, tieOf, type Replier } from './bunnyfeedsReplies'
import { jealousOf } from '../../shared/bunnyfeedsAbout'
import { fileDueFeedMemories, holdFeedMemories, previousFeedMemories } from './bunnyfeedsMemory'
import { readBunnyfeedsContext } from './bunnyfeedsReadContext'
import { pictureOf } from './bunnyfeedsPicture'
import { commentData, postData, threadWork, visibleFeedComments } from './bunnyfeedsData'

/** The reader's own name on a comment he left. */
const PLAYER_HANDLE = 'you'

/** One post owed an answer, with where it lives. */
interface Owed {
  charId: string
  post: SocialPost
  work: ThreadWork
}

/** Who besides the poster the game let into one post's round, so the filing holds to it. */
interface Joiners {
  /** Roster girls: the friend the roll offered, girls he tagged, girls answering him back. */
  girls: Set<string>
  /** Whether one new follower may chime in. */
  follower: boolean
  /** Followers answering him back, by handle. */
  followersBack: Set<string>
  /** Girls he answered directly who let it go unanswered this round; each still remembers it. */
  silent: Set<string>
}

/** A post's repliers with each girl in `charIds` added, once each and never the poster. */
function withGirls(repliers: Replier[], charIds: readonly string[], posterId: string): Replier[] {
  const { npcRelationships } = readBunnyfeedsContext()
  const listed = new Set(repliers.map(({ character }) => character.charId))
  const added: Replier[] = []
  for (const charId of charIds) {
    if (charId === posterId || listed.has(charId)) continue
    const replier = replierOf(charId, posterId, npcRelationships)
    if (!replier) continue
    listed.add(charId)
    added.push(replier)
  }
  return [...repliers, ...added]
}

/**
 * Whom each of the reader's comments answers directly, other than the poster: the author of the
 * comment it went under, and anybody whose handle he wrote in it. A roster girl by her id, a
 * follower by handle.
 */
function addressedBy(
  mine: PostComment,
  shown: readonly PostComment[],
  posterId: string
): Array<{ charId?: string; handle: string }> {
  const others = shown.filter((one) => !commentData.read(one).player && commentData.read(one).charId !== posterId)
  const under = others.find((one) => one.id === commentData.read(mine).replyTo)
  const named = others.filter((one) =>
    new RegExp(`(^|\\s)@${one.handle.replace(/\./g, '\\.')}(?![\\w.])`).test(mine.text)
  )
  const seen = new Set<string>()
  return [...(under ? [under] : []), ...named].flatMap((one) => {
    const key = commentData.read(one).charId ?? `@${one.handle}`
    if (seen.has(key)) return []
    seen.add(key)
    const { charId } = commentData.read(one)
    return [{ ...(charId ? { charId } : {}), handle: one.handle }]
  })
}

/**
 * On a post about the reader, the characters with a stake in it who have commented under it
 * already, other than the poster, each once with her handle; none under any other post.
 */
function stakeholdersIn(
  post: SocialPost,
  shown: readonly PostComment[],
  posterId: string
): Array<{ charId: string; handle: string }> {
  const data = postData.read(post)
  if (!data.aboutReader) return []
  const stake = new Set(data.stakeholders ?? [])
  const seen = new Set<string>()
  return shown.flatMap((one) => {
    const { charId } = commentData.read(one)
    if (!charId || charId === posterId || !stake.has(charId) || seen.has(charId)) return []
    seen.add(charId)
    return [{ charId, handle: one.handle }]
  })
}

/** Who said a comment, worded for the thread block. */
function whoSaid(comment: PostComment, posterId: string): string {
  const game = readBunnyfeedsContext()
  const data = commentData.read(comment)
  if (data.player) return 'the reader'
  const character = data.charId ? game.characters[data.charId] : undefined
  if (!character) return `@${comment.handle} (a follower)`
  const key = charKeyOf(character.firstName, character.lastName)
  return data.charId === posterId
    ? `${character.firstName} (the poster)`
    : `${character.firstName} ("${key}")`
}

/** One thread call and any backoff sleeps that must end when its game is left. */
interface PendingCall {
  done: boolean
  sleepers: Set<() => void>
}

const THREAD_GROUP = 'threads'
const pendingCall = modState<PendingCall | null>(BUNNYFEEDS, { initial: null, lifetime: 'game' })
let previousCall: PendingCall | null = null
pendingCall.subscribe(call => {
  const previous = previousCall
  previousCall = call
  if (call !== null || !previous || previous.done) return
  resetFeedThreads()
  previous.sleepers.forEach(cancel => cancel())
  void cancelCalls(BUNNYFEEDS, THREAD_GROUP).catch(() => {})
})

/** Both the run token and the game-lifetime call must still belong to this request. */
function callStale(run: object, pending: PendingCall): boolean {
  return runStale(run) || pendingCall.get() !== pending
}

/** Sends the prompt, re-sending itself quietly for as long as its budget lasts. */
async function send(
  request: StructuredRequest, run: object, pending: PendingCall
): Promise<FeedThreadsResponse | null> {
  for (let spent = 0; ; spent++) {
    const result = await completeStructured<FeedThreadsResponse>(BUNNYFEEDS, request, { group: THREAD_GROUP })
    if (callStale(run, pending)) return null
    if (result.ok) return result.data
    const again = await retrySilently('feed threads', result.error, spent, {
      onSleep: (cancel) => {
        pending.sleepers.add(cancel)
        if (callStale(run, pending)) cancel()
      }
    })
    if (callStale(run, pending)) return null
    if (!again) {
      console.warn('[feed] no thread replies:', result.error.message)
      return null
    }
  }
}

interface Job {
  charId: string
  postId: string
  id: string
  now: number
  shownAt: number
  night: boolean
}

// Build each request only when the preceding reply and its judgment are available.
let queue = new Map<string, Job>()
let running: Promise<void> | undefined

export function resetFeedThreads(): void {
  queue = new Map()
  running = undefined
  resetDeliveries()
}

function enqueue(jobs: Job[]): Promise<void> {
  for (const job of jobs) {
    if (queue.has(job.id)) continue
    queue.set(job.id, job)
    setDelivery(job.id, 'waiting')
  }
  if (!running && queue.size) running = drain(queue, currentRun())
  return running ?? Promise.resolve()
}

async function drain(jobs: Map<string, Job>, run: object): Promise<void> {
  for (const job of jobs.values()) {
    if (jobs !== queue || runStale(run)) break
    setDelivery(job.id, 'writing')
    let sent = false
    try {
      sent = await answerComment(job, run)
    } catch (err) {
      console.warn('[feed] no thread replies:', messageOf(err))
    }
    if (jobs !== queue || runStale(run)) break
    jobs.delete(job.id)
    setDelivery(job.id, sent ? 'sent' : 'failed')
  }
  if (jobs === queue) running = undefined
}

/** Recover unanswered comments after a missed call or reload, one request apiece. */
export function armFeedThreads(showAt: 'now' | 'next' = 'now'): Promise<void> {
  const game = readBunnyfeedsContext()
  const now = globalSlotOf(game.date, game.time)
  const jobs: Job[] = []
  if (!game.playthroughId || !ownsPostComments(BUNNYFEEDS)) return Promise.resolve()
  for (const [charId, info] of Object.entries(game.charInfo)) {
    for (const post of info.feed ?? []) {
      const work = threadWork(post.comments, charId, postData.read(post).threadedThrough, now)
      for (const { id } of work?.player ?? []) {
        jobs.push({ charId, postId: post.id, id, now, shownAt: showAt === 'next' ? now + 1 : now,
          night: game.heldSlot !== undefined })
      }
    }
  }
  return enqueue(jobs)
}

async function answerComment(job: Job, run: object): Promise<boolean> {
  const game = readBunnyfeedsContext()
  if (!game.playthroughId || !ownsPostComments(BUNNYFEEDS)) return false
  const { now, shownAt, night } = job
  const target = game.charInfo[job.charId]?.feed?.find(post => post.id === job.postId)
  if (!target) return false
  const comments = target.comments ?? []
  const index = comments.findIndex(one => one.id === job.id)
  if (index < 0) return false
  // Later sends must not change this round's winding-down rule or leak into its prompt.
  const history = comments.filter((one, i) => i <= index || !commentData.read(one).player)
  const remaining = threadWork(history, job.charId, postData.read(target).threadedThrough, now)
  const mine = remaining?.player.find(one => one.id === job.id)
  if (!remaining || !mine) return false
  const work = { ...remaining, player: [mine] }
  const owed: Owed = { charId: job.charId, post: target, work }

  // Short refs the reply names comments by, unique across the whole call.
  const byRef = new Map<string, PostComment>()
  const refOf = new Map<string, string>()
  const postRef = 'p1'
  const { charId, post } = owed
  const character = game.characters[charId]
  const info = game.charInfo[charId]
  if (!character || !info) return false
  // What the feed shows, a held night's due answers included.
  const shown = visibleFeedComments(history, now, night ? shownAt : undefined)
  // Earlier replies to the reader can still be waiting for their landing. Include them
  // as context only, without making those comments eligible for another answer.
  const earlier = new Set(shown.filter(one => commentData.read(one).player && one.id !== mine.id).map(one => one.id))
  const linesSoFar = shown.filter(one => one.id !== mine.id)
  for (const one of history) {
    const parent = commentData.read(one).replyTo
    if (parent && earlier.has(parent) && !shown.includes(one)) linesSoFar.push(one)
  }
  linesSoFar.push(mine)
  for (const comment of linesSoFar) {
    const ref = `c${byRef.size + 1}`
    byRef.set(ref, comment)
    refOf.set(comment.id, ref)
  }
  // Who joins this round besides her: rolled here, so the model is told who rather than handed
  // a crowd. A thread winding down hears only from the girls he tagged.
  const open = work.player.length > 0 && !work.windingDown
  const tagged = work.player.flatMap((one) => (commentData.read(one).tags ?? []).filter((id) => id !== charId))
  const friend = open ? joiningFriendOf(charId, game.npcRelationships) : null
  const answersBack: Array<{ ref: string; who: string; stake?: true }> = []
  const girlsBack: string[] = []
  const silent: Array<{ ref: string; charId: string; stake?: true }> = []
  const followersBack = new Set<string>()
  // On a post about the reader, everyone with a stake already in the thread reacts to anything he says.
  const stake = stakeholdersIn(post, shown, charId)
  for (const mine of open ? work.player : []) {
    const direct = addressedBy(mine, shown, charId)
    const staked = stake.filter((one) => !direct.some((target) => target.charId === one.charId))
    const targets = [
      ...direct.map((target) => ({ target, byStake: {} })),
      ...staked.map((target) => ({ target, byStake: { stake: true as const } }))
    ]
    for (const { target, byStake } of targets) {
      if (target.charId) {
        const girl = game.characters[target.charId]
        if (!girl || tagged.includes(target.charId) || girlsBack.includes(target.charId)) continue
        if (silent.some((one) => one.charId === target.charId)) continue
        if (Math.random() >= ADDRESSED_GIRL_CHANCE) {
          silent.push({ ref: refOf.get(mine.id) ?? '', charId: target.charId, ...byStake })
          continue
        }
        girlsBack.push(target.charId)
        answersBack.push({
          ref: refOf.get(mine.id) ?? '',
          who: `${girl.firstName} ("${charKeyOf(girl.firstName, girl.lastName)}")`,
          ...byStake
        })
      } else {
        if (followersBack.has(target.handle) || Math.random() >= ADDRESSED_FOLLOWER_CHANCE) continue
        followersBack.add(target.handle)
        answersBack.push({ ref: refOf.get(mine.id) ?? '', who: `@${target.handle}` })
      }
    }
  }
  const follower =
    open &&
    Math.random() < followerChance(followingOf(game.playthroughId, charId, character))
  const repliers = withGirls(friend ? [friend] : [], [...tagged, ...girlsBack], charId)
  const joiners: Joiners = {
    girls: new Set(repliers.map(({ character: girl }) => girl.charId)),
    follower,
    followersBack,
    silent: new Set(silent.map((one) => one.charId))
  }

  const lines: ThreadLine[] = linesSoFar.map((comment) => ({
    ref: refOf.get(comment.id) ?? '',
    who: whoSaid(comment, charId),
    text: comment.text,
    ...(commentData.read(comment).replyTo && refOf.has(commentData.read(comment).replyTo ?? '')
      ? { replyTo: refOf.get(commentData.read(comment).replyTo ?? '') }
      : {})
  }))
  const thread: FeedThread = {
    postRef,
    character,
    info,
    charKey: charKeyOf(character.firstName, character.lastName),
    texted: hasTexted(game.bunnyboard.conversations[charId]),
    post: {
      text: post.text,
      date: post.date,
      time: post.time,
      ...pictureOf(post)
    },
    lines,
    mustAnswer: work.player.map((one) => refOf.get(one.id) ?? ''),
    mayAnswer: work.others.map((one) => refOf.get(one.id) ?? ''),
    mayAnswerCount: work.othersLeft,
    ...(work.windingDown ? { windingDown: true } : {}),
    repliers,
    follower,
    answersBack,
    silent: silent.flatMap(({ ref, charId: girlId, stake: byStake }) => {
      const replier = replierOf(girlId, charId, game.npcRelationships)
      return replier ? [{ ref, replier, ...(byStake ? { stake: byStake } : {}) }] : []
    }),
    ...(postData.read(post).aboutReader
      ? {
          taggedTies: [...new Set(tagged)].flatMap((girlId) => {
            const girl = game.characters[girlId]
            return girl ? [{ charId: girlId, jealous: jealousOf(tieOf(girl, game.charInfo[girlId], game.date)) }] : []
          })
        }
      : {}),
    tagged: work.player.flatMap((one) =>
      (commentData.read(one).tags ?? []).flatMap((tagged) => {
        const girl = game.characters[tagged]
        return girl && tagged !== charId
          ? [{ ref: refOf.get(one.id) ?? '', name: girl.firstName }]
          : []
      })
    )
  }
  const request = buildFeedThreadsPrompt(
    {
      playthroughId: game.playthroughId ?? 'unsaved',
      stats: game.stats,
      readerPronouns: game.readerPronouns,
      lessNsfwText: lessNsfwText(),
      date: game.date,
      season: game.calendar.season,
      previous: previousFeedMemories(game, shownAt),
      threads: [thread]
    },
    SETTING,
    readerPromptText() ?? ''
  )

  const pending: PendingCall = { done: false, sleepers: new Set() }
  pendingCall.set(pending)
  try {
    const reply = await send(request, run, pending)
    if (callStale(run, pending) || !reply) return false
    if (!fileReplies(reply, owed, byRef, postRef, joiners, now, shownAt, night, run)) return false
    saveThreads(run)
    const saved = readBunnyfeedsContext().charInfo[job.charId]?.feed?.find(post => post.id === job.postId)
    return saved?.comments?.some(one => {
      const data = commentData.read(one)
      return data.replyTo === job.id && data.charId === job.charId
    }) ?? false
  } finally {
    pending.done = true
    if (pendingCall.get() === pending) pendingCall.set(null)
  }
}

/**
 * Writes the save as soon as a round is filed, rather than leaving it for the loop's next write:
 * the replies and held memories live on her posts, so a game closed before then loses them. The
 * autosave records the last decision point, so nothing half-streamed is written; mid-stream the
 * loop's own imminent write carries them.
 */
export function saveThreads(run: object): void {
  void saveChanges(BUNNYFEEDS, { run }).then(result => {
    if (!result.ok && !['MOD_WRITE_STALE', 'MOD_WRITE_OFF', 'MOD_WRITE_NO_GAME'].includes(result.error.code)) {
      console.warn('[bunnyfeeds] replies could not be saved:', result.error.message)
    }
  })
}

/**
 * Files what the call wrote: the poster answers only what her post owed and no more of other
 * people's than her cap allows; anybody else only where the round let them in (`joiners`), a
 * few at most, to anyone in the thread or to the post.
 */
function fileReplies(
  reply: FeedThreadsResponse,
  { charId: posterId, post, work }: Owed,
  byRef: ReadonlyMap<string, PostComment>,
  postRef: string,
  letIn: Joiners,
  now: number,
  shownAt: number,
  night: boolean,
  run: object
): boolean {
  const game = readBunnyfeedsContext()
  if (!ownsPostComments(BUNNYFEEDS) || runStale(run)) return false
  if (!game.charInfo[posterId]?.feed?.some(current => current.id === post.id)) return false
  const filed: PostComment[] = []
  // The poster and silent readers remember the exchange alongside anyone who answers.
  const commentedOn = new Set([posterId, ...letIn.silent])
  const spoke = new Set<string>()
  let capLeft = work.othersLeft
  let followerLeft = letIn.follower
  const owedIds = new Set([...work.player, ...work.others].map(one => one.id))

  for (const one of reply.replies ?? []) {
    const to = one.to?.trim() ?? ''
    const comment = byRef.get(to)
    const text = one.text?.trim()
    if ((!comment && to !== postRef) || !text) continue
    if (comment && commentData.read(comment).player && !owedIds.has(comment.id)) continue
    const from = one.from?.trim() ?? ''
    const fromId = from && !from.startsWith('@') ? game.charKeyToId[from] : undefined
    if (from && !from.startsWith('@') && !fromId) {
      console.warn(`[feed] thread reply from unknown key "${one.from}"`)
    }
    // A follower answering him back is named by her handle, and keeps the face she had.
    const back = from.startsWith('@')
      ? (post.comments ?? []).find(
          (said) => {
            const data = commentData.read(said)
            return !data.charId && !data.player && said.handle === from.slice(1)
          }
        )
      : undefined

    if (fromId === posterId) {
      // She answers what is owed under her own post; she does not comment on it.
      if (!comment || !owedIds.has(comment.id)) continue
      if (!commentData.read(comment).player) {
        if (capLeft <= 0) continue
        capLeft--
      }
    } else {
      // Nobody answers themselves, only who the round let in speaks, and each of them once.
      if (comment && fromId && commentData.read(comment).charId === fromId) continue
      const speaker = fromId ?? back?.handle ?? ''
      if (fromId) {
        if (!letIn.girls.has(fromId) || spoke.has(speaker)) continue
      } else if (from.startsWith('@')) {
        if (!back || !letIn.followersBack.has(back.handle) || comment?.handle === back.handle) continue
        if (spoke.has(speaker)) continue
      } else {
        if (!followerLeft) continue
        followerLeft = false
      }
      if (fromId || back) spoke.add(speaker)
    }

    filed.push(commentData.with<PostComment>({
      id: crypto.randomUUID(),
      handle: fromId
        ? game.charInfo[fromId]?.handle ?? strangerHandle()
        : back?.handle ?? strangerHandle(),
      emoji: fromId ? '' : back?.emoji ?? drawFeedEmoji(1)[0] ?? FEED_EMOJI[0],
      text,
      at: shownAt
    }, {
      ...(night ? { night: true } : {}),
      ...(fromId ? { charId: fromId } : {}),
      ...(comment ? { replyTo: comment.id } : {})
    }))
    const known = fromId ? game.charInfo[fromId] : undefined
    if (
      (comment ? commentData.read(comment).player : undefined) &&
      fromId &&
      fromId !== posterId &&
      known
    ) {
      commentedOn.add(fromId)
    }
  }

  if (!filed.length || !addComments(posterId, post.id, filed, run).ok) return false
  for (const old of post.comments ?? []) {
    commentData.update({ kind: 'comment', charId: posterId, postId: post.id, commentId: old.id },
      data => data, { run })
  }
  const progress = postData.update({ kind: 'post', charId: posterId, postId: post.id },
    data => ({ ...data, threadedThrough: now }), { run })
  if (!progress.ok) return false
  const remembered: string[] = []
  const held: HeldFeedMemory[] = []
  for (const memory of reply.memories ?? []) {
    const charId = game.charKeyToId[memory.char?.trim() ?? '']
    const type = MEMORY_TYPES.find((one) => one === memory.type)
    const desc = memory.desc?.trim().replace(SAID_WHERE, '')
    const youDesc = memory.youDesc?.trim().replace(SAID_WHERE, '')
    if (!charId || !commentedOn.has(charId) || !type || !desc) continue
    // Accept one judgment across all her exchanges in this call.
    commentedOn.delete(charId)
    held.push({ charId, at: shownAt, type, desc, ...(youDesc ? { youDesc } : {}), posterId })
    remembered.push(game.characters[charId]?.firstName ?? charId)
  }

  // Held with the answers: the slot they show in files them, so she remembers what is on the feed.
  holdFeedMemories(posterId, post.id, held, run)
  // The clock may have advanced while the reply was being written.
  const current = globalSlotOf(game.date, game.time)
  if (shownAt <= current) fileDueFeedMemories(current, run)

  const replies = filed.length
  console.log(
    `[bunnyfeeds] answered 1 post: ${replies} repl${replies === 1 ? 'y' : 'ies'}, ` +
      (remembered.length > 0 ? `memory for ${remembered.join(', ')}` : 'no memory')
  )
  return true
}

/**
 * Where it happened, said at the end of a memory although the call is told the game adds that
 * itself: "under her post", "on Ami's post", "in her comments". Taken off, so it is said once.
 */
const SAID_WHERE =
  /,?\s+(?:under|on|in|beneath)\s+(?:her|his|their|my|a|the|[\p{L}'’.-]+(?:'s|’s))\s+(?:own\s+)?(?:post|feed|comments?|comment section|thread)\s*\.?$/iu

/** A stranger's handle off the shared bag, so the four thousand do not repeat too soon. */
function strangerHandle(): string {
  const [one] = drawFeedHandles(1)
  return one ?? FEED_HANDLE_POOL[0].handle
}

/** Ask for the answer as soon as the comment is on the post. */
export function leavePlayerComment(
  charId: string,
  postId: string,
  text: string,
  replyTo?: string,
  tags: readonly string[] = []
): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const game = readBunnyfeedsContext()
  if (!game.playthroughId) return false
  const comment = commentData.with<PostComment>({
    id: crypto.randomUUID(),
    handle: PLAYER_HANDLE,
    emoji: '',
    text: trimmed,
    at: globalSlotOf(game.date, game.time)
  }, {
    player: true,
    ...(replyTo ? { replyTo } : {}),
    ...(tags.length > 0 ? { tags: [...tags] } : {})
  })
  if (!addComments(charId, postId, [comment], currentRun()).ok) return false
  void enqueue([{ charId, postId, id: comment.id, now: comment.at, shownAt: comment.at + 1,
    night: game.heldSlot !== undefined }])
  return true
}

/** Adds native comments with the kit's ownership, target and run checks. */
function addComments(
  charId: string, postId: string, comments: readonly PostComment[], run: object
) {
  return addPostComments(BUNNYFEEDS, { charId, postId }, comments, { run })
}
