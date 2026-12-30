import { recordField, saveField, type PostFiling } from '@vx/modkit/renderer'
import { globalSlotOf, type PostComment, type SocialPost, type TimeSlot } from '@vx/modkit/shared'
import { READER_TAG } from '../../shared/bunnyfeedsAbout'
import {
  BUNNYFEEDS,
  BUNNY_MEMORY_TYPES,
  MAX_POSTER_REPLIES,
  WRAP_UP_AFTER,
  type BunnyCommentData,
  type BunnyPostData,
  type FeedNote,
  type FeedNoteKind,
  type HeldFeedMemory,
  type ThreadWork
} from '../../shared/bunnyfeeds'

/** A JSON object, or an empty object for a malformed saved value. */
function objectOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

/** A recorded id, kept exactly as written when it is nonblank. */
function idOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** The nonblank strings of a saved list; none for anything else. */
function idsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === 'string' && Boolean(one.trim()))
    : []
}

/** Reads the comment fields from its slice, or from a pre-switch comment. */
function normalizeComment(stored: unknown, legacy: Readonly<Record<string, unknown>>): BunnyCommentData {
  const value = objectOf(stored !== undefined ? stored : legacy)
  const charId = idOf(value.charId)
  const replyTo = idOf(value.replyTo)
  const tags = idsOf(value.tags)
  return {
    ...(charId ? { charId } : {}),
    ...(stored !== undefined && value.night === true ? { night: true } : {}),
    ...(value.player === true ? { player: true } : {}),
    ...(value.read === true ? { read: true } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(tags.length ? { tags } : {})
  }
}

/** Reads one valid memory waiting for its reply to arrive. */
function heldMemory(value: unknown): HeldFeedMemory[] {
  const one = objectOf(value)
  const charId = idOf(one.charId)
  const type = BUNNY_MEMORY_TYPES.find(type => type === one.type)
  if (!charId || !type || !Number.isSafeInteger(one.at) ||
      typeof one.desc !== 'string' || !one.desc.trim()) return []
  const posterId = idOf(one.posterId)
  const youDesc = typeof one.youDesc === 'string' && one.youDesc.trim() ? one.youDesc : undefined
  return [{ charId, at: one.at as number, type, desc: one.desc,
    ...(typeof one.order === 'number' && Number.isSafeInteger(one.order) && one.order > 0 ? { order: one.order } : {}),
    ...(youDesc ? { youDesc } : {}),
    ...(posterId ? { posterId } : {}) }]
}

/** Reads thread progress and held memories from a post of either storage format. */
function normalizePost(stored: unknown, legacy: Readonly<Record<string, unknown>>): BunnyPostData {
  const value = objectOf(stored !== undefined ? stored : legacy)
  const stakeholders = idsOf(value.stakeholders)
  const tags = idsOf(value.tags)
  const cast = idsOf(value.cast)
  return {
    ...(Number.isSafeInteger(value.threadedThrough)
      ? { threadedThrough: value.threadedThrough as number } : {}),
    ...(Array.isArray(value.heldMemories)
      ? { heldMemories: value.heldMemories.flatMap(heldMemory) } : {}),
    ...(value.aboutReader === true ? { aboutReader: true } : {}),
    ...(stakeholders.length ? { stakeholders } : {}),
    ...(cast.length ? { cast } : {}),
    ...(tags.length ? { tags } : {}),
    ...(value.read === true ? { read: true } : {}),
    ...(value.taggedLate === true ? { taggedLate: true } : {}),
    ...(typeof value.outAt === 'number' && Number.isFinite(value.outAt) ? { outAt: value.outAt } : {})
  }
}

export const commentData = recordField<BunnyCommentData>(BUNNYFEEDS, {
  empty: {},
  legacy: ['charId', 'player', 'read', 'replyTo', 'tags'],
  normalize: normalizeComment
})

export const postData = recordField<BunnyPostData>(BUNNYFEEDS, {
  empty: {},
  legacy: ['threadedThrough', 'heldMemories'],
  normalize: normalizePost
})

interface OpeningTags {
  date: number
  time: TimeSlot
  tags: Record<string, string>
}

export const feedData = saveField<{ readThrough?: number; openingTags?: OpeningTags }>(BUNNYFEEDS, {
  empty: {},
  normalize: (stored) => {
    const value = objectOf(stored)
    const { date, time, tags } = objectOf(value.openingTags)
    const openingTags: OpeningTags | undefined = Number.isSafeInteger(date) && (time === 0 || time === 1)
      ? {
          date: date as number,
          time,
          tags: Object.fromEntries(Object.entries(objectOf(tags)).filter((entry): entry is [string, string] =>
            typeof entry[1] === 'string' && !!entry[1].trim()))
        }
      : undefined
    return {
      ...(Number.isSafeInteger(value.readThrough) ? { readThrough: value.readThrough as number } : {}),
      ...(openingTags ? { openingTags } : {})
    }
  },
  carry: ({ readThrough }) => readThrough === undefined ? {} : { readThrough }
})

/** Only pass replies already visible on the slot clock. */
export function threadStartsOpen(root: PostComment, replies: readonly PostComment[], posterId: string): boolean {
  return !!commentData.read(root).player || replies.some(reply => {
    const data = commentData.read(reply)
    return data.player || data.charId === posterId
  })
}

/** What the thread owes now, using the comment handle for both legacy and migrated records. */
export function threadWork(
  comments: readonly PostComment[] | undefined,
  posterId: string,
  threadedThrough: number | undefined,
  now: number
): ThreadWork | null {
  if (!comments || comments.length === 0) return null
  const player = comments.filter(one =>
    commentData.read(one).player && one.at <= now &&
    !comments.some(reply => commentData.read(reply).replyTo === one.id &&
      commentData.read(reply).charId === posterId)
  )
  if (player.length === 0) return null
  const since = threadedThrough ?? Number.NEGATIVE_INFINITY
  const answeredOthers = comments.flatMap(one => {
    const data = commentData.read(one)
    if (data.charId !== posterId || !data.replyTo) return []
    const target = comments.find(target => target.id === data.replyTo)
    return !target || !commentData.read(target).player ? [data.replyTo] : []
  })
  const othersLeft = Math.max(0, MAX_POSTER_REPLIES - answeredOthers.length)
  const others = othersLeft > 0 ? comments.filter(one =>
    one.at > since && one.at <= now && !answeredOthers.includes(one.id) && !commentData.read(one).player &&
    commentData.read(one).charId !== posterId
  ) : []
  const windingDown = comments.filter(one =>
    commentData.read(one).player && one.at <= now
  ).length >= WRAP_UP_AFTER
  return { player, others, othersLeft, windingDown }
}

/** Moves post metadata with the native comment clock at New Game+. */
export function carriedThread(post: SocialPost, days: number): SocialPost {
  const data = postData.read(post)
  if (data.threadedThrough === undefined && !data.heldMemories) return post
  const back = globalSlotOf(days, 0)
  return postData.with(post, {
    ...data,
    ...(data.threadedThrough !== undefined ? { threadedThrough: data.threadedThrough - back } : {}),
    ...(data.heldMemories ? {
      heldMemories: data.heldMemories.map(memory => ({ ...memory, at: memory.at - back }))
    } : {})
  })
}

/** Includes replies due at the held slot, while new night answers wait for the morning. */
export function visibleFeedComments(
  comments: readonly PostComment[] | undefined,
  now: number,
  heldSlot?: number
): PostComment[] {
  return (comments ?? []).filter(comment =>
    comment.at <= (heldSlot ?? now) &&
    (heldSlot === undefined || comment.at <= now || !commentData.read(comment).night)
  )
}


/** Her post that tags the reader, as a notification: the post standing as one of her comments. */
function taggedNote(posterId: string, post: SocialPost, handle: string): FeedNote[] {
  const data = postData.read(post)
  if (!data.tags?.includes(READER_TAG)) return []
  const comment = commentData.with<PostComment>({
    // An id no comment has, since comment ids are UUIDs.
    id: `tagged:${post.id}`,
    handle,
    emoji: '',
    text: post.text,
    at: globalSlotOf(post.date, post.time)
  }, { charId: posterId, ...(data.read ? { read: true as const } : {}) })
  return [{ posterId, postId: post.id, comment, kind: 'tagged', ...(data.taggedLate ? { late: true as const } : {}) }]
}

/** Replies to his comments and posts tagging him, read from either format and sorted as the feed shows them. */
export function feedNotes(
  posts: ReadonlyArray<{ posterId: string; post: SocialPost; handle?: string }>,
  now: number,
  heldSlot?: number
): FeedNote[] {
  const notes = posts.flatMap(({ posterId, post, handle }) => {
    const said = visibleFeedComments(post.comments, now, heldSlot)
    const his = new Map(said.filter(one => commentData.read(one).player).map(one => [one.id, one]))
    return said.flatMap((one): FeedNote[] => {
      const data = commentData.read(one)
      const target = data.replyTo && !data.player ? his.get(data.replyTo) : undefined
      if (!target) return []
      const kind: FeedNoteKind = data.charId === posterId ? 'poster' : 'reply'
      return [{ posterId, postId: post.id, comment: one, kind }]
    }).concat(taggedNote(posterId, post, handle ?? ''))
  })
  return notes.sort((a, b) => b.comment.at - a.comment.at)
}

/** A reply neither marked read nor covered by the board-wide read mark. */
export function feedNoteUnread(note: FeedNote, readThrough: number | undefined): boolean {
  return !commentData.read(note.comment).read &&
    (note.late === true || note.comment.at > (readThrough ?? Number.NEGATIVE_INFINITY))
}

/** How many of the current notifications remain unread. */
export function unreadFeedNotes(notes: readonly FeedNote[], readThrough: number | undefined): number {
  return notes.filter(note => feedNoteUnread(note, readThrough)).length
}

/**
 * The global slot of each character's newest post about the reader, and the days and casts of
 * every post about him, for whose turn it is and which scenes have had one lately.
 */
export function readerHistory(
  feeds: ReadonlyArray<{ charId: string; posts: readonly SocialPost[] }>
): { lastPosted: Map<string, number>; casts: Array<{ date: number; cast: readonly string[] }> } {
  const lastPosted = new Map<string, number>()
  const casts: Array<{ date: number; cast: readonly string[] }> = []
  for (const { charId, posts } of feeds) {
    for (const post of posts) {
      const data = postData.read(post)
      if (!data.aboutReader) continue
      const at = globalSlotOf(post.date, post.time)
      lastPosted.set(charId, Math.max(at, lastPosted.get(charId) ?? at))
      casts.push({ date: post.date, cast: data.cast ?? [charId] })
    }
  }
  return { lastPosted, casts }
}

/** Photo hands filers the same people it puts on the saved shot. */
export function readerInScenePicture(filing: PostFiling): boolean {
  const people = filing.reply.photoScenePeople
  return filing.reply.photoScenePost === true && Array.isArray(people) && people.includes(READER_TAG)
}
