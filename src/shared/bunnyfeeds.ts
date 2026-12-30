import type { PostComment, MemoryType } from '@vx/modkit/shared'

/** Bunnyfeeds' private saved fields and the thread call's reply shape. */

export const BUNNYFEEDS = 'bunnyfeeds'

export const BUNNY_MEMORY_TYPES: readonly MemoryType[] = ['loved', 'liked', 'disliked', 'hated']

/** The fields Bunnyfeeds keeps on one native comment. */
export interface BunnyCommentData {
  charId?: string
  night?: true
  player?: true
  read?: true
  replyTo?: string
  /** Who the comment tags: the reader as `reader`, a character by charId. */
  tags?: string[]
}

/** The thread progress and memories kept on one native post. */
export interface BunnyPostData {
  threadedThrough?: number
  heldMemories?: HeldFeedMemory[]
  /** A post about the reader, written after a scene. */
  aboutReader?: true
  /** On a post about the reader: the characters with a stake in it who were planned into its thread. */
  stakeholders?: string[]
  /** Who the post's words tag: the reader as `reader`, a character by charId. */
  tags?: string[]
  /** On a post about the reader: everyone in the scene it looks back on, the poster among them. */
  cast?: string[]
  /** The notification that the post tags the reader has been read. */
  read?: true
  /** The tag arrives independently of the post date and stays unread until explicitly read. */
  taggedLate?: true
  /** When a post about the reader was filed, so it sorts after what its slot posted before it. */
  outAt?: number
}

/** One girl's memory of a thread, waiting for the slot its answers show. */
export interface HeldFeedMemory {
  /** Creation order across posts arriving together. */
  order?: number
  charId: string
  at: number
  type: MemoryType
  desc: string
  /** The same memory said to the reader as "you", for the closing's line. */
  youDesc?: string
  /** The girl whose post it happened under; her own when it is the poster's memory. */
  posterId?: string
}

/**
 * The thread call's reply: new comments, each naming the comment it answers by the short ref the
 * prompt gave it, and what each poster made of the reader's comments. `from` is a roster key, or
 * empty for a stranger.
 */
export interface FeedThreadsResponse {
  replies?: Array<{ to: string; from: string; text: string }>
  memories?: Array<{ char: string; type: string; desc: string; youDesc?: string }>
}

/** How many comments by other people the poster herself answers under one post. */
export const MAX_POSTER_REPLIES = 3

/** How many comments the reader leaves under one post before she starts wrapping the thread up. */
export const WRAP_UP_AFTER = 6

/** What one post's thread still owes: the comments that need an answer this round. */
export interface ThreadWork {
  /** The reader's comments she has not answered yet; each one gets an answer from the poster. */
  player: PostComment[]
  /** Other people's comments she may still answer, within what her reply cap has left. */
  others: PostComment[]
  /** How many of `others` she may answer. */
  othersLeft: number
  /** The thread has run long: she starts winding it down and only girls he tagged join in. */
  windingDown: boolean
}

/** Who answered the reader: the poster under her own post, or anybody else; or a post that tags him. */
export type FeedNoteKind = 'poster' | 'reply' | 'tagged'

/** One reply to the reader, under one of her posts, or her post that tags him. */
export interface FeedNote {
  posterId: string
  postId: string
  /** The reply; for a post that tags him, the post itself as one, under an id no comment has. */
  comment: PostComment
  kind: FeedNoteKind
  /** A post tag whose unread status is independent of the date read mark. */
  late?: true
}

/**
 * Whether a Photo Feature of this version files posts about the reader as such: 1.11.0 and newer.
 * An older or unreadable version files them as ordinary posts, so Bunnyfeeds keeps them its own.
 */
export function photoFilesAboutPosts(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '')
  if (!match) return false
  const [major, minor] = [Number(match[1]), Number(match[2])]
  return major > 1 || (major === 1 && minor >= 11)
}
