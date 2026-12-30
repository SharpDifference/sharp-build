import { npcPairOf, type CharFlags, type NpcRelationshipMap } from '@vx/modkit/shared'
import { feedClose } from './bunnyfeedsCrowd'

/**
 * A post about the reader after a scene: who posts it, who has a stake in it and comments, the
 * tags in its words, and which of the written comments are kept. Pure; the stores hand it the
 * game's flags, dispositions and friendships as plain data.
 */

/** The tag a post or comment stores for the reader, beside the charIds of the characters it tags. */
export const READER_TAG = 'reader'

/** The reader's handle where a post or comment tags him: his name, lowercase, run together. */
export function feedReaderHandle(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '')
}

/** The chance a scene's post about the reader is asked for when Bunnyfeeds writes it alone, without a picture. */
export const ABOUT_POST_CHANCE = 0.4

/** How many days a scene cast waits after a post about the reader before it gets another. */
export const ABOUT_COOLDOWN_DAYS = 7

/** How many characters besides the poster comment under a post about the reader. */
export const MAX_STAKEHOLDERS = 3

/** How many comments one character with a stake leaves under it. */
export const STAKEHOLDER_COMMENTS = 2

/** How many hurt characters remember a post about the reader. */
export const MAX_HURT = 2

/** One character as a post about the reader reads her: what the game holds of her and him. */
export interface ReaderTie {
  charId: string
  flags: Pick<CharFlags, 'isLover' | 'hasCrush' | 'benefits' | 'harem'>
  /** Whether she has the Promiscuous trait, which opens her to sharing unless she is his and has not agreed to. */
  promiscuous: boolean
  /** Her affection tier toward the reader. */
  disposition: 'devoted' | 'trusted' | 'friendly' | 'neutral' | 'annoyed' | 'hostile'
  /** They broke up and are not back together; never set while she is his lover. */
  ex: boolean
}

/** Whether she shares the reader with other girls without minding: she agreed, or she is open. */
function sharing(tie: ReaderTie): boolean {
  if (tie.flags.harem) return true
  return tie.promiscuous && !tie.flags.isLover
}

/** Whether she is jealous of another girl over the reader: his lover, crush or benefits, and not sharing him. */
export function jealousOf(tie: ReaderTie): boolean {
  const { isLover, hasCrush, benefits } = tie.flags
  return (isLover || hasCrush || benefits) && !sharing(tie)
}

/** Whether a post about the reader by `posterId` reads to her as him cheating: his lover, not sharing him, not the poster. */
export function cheatedOn(tie: ReaderTie, posterId: string): boolean {
  return tie.charId !== posterId && tie.flags.isLover && !sharing(tie)
}

/**
 * How much a post about the reader by `posterId` matters to her: her strongest tie to him, and
 * one more if she is jealous. An ex has none.
 */
export function stakeOf(tie: ReaderTie, posterId: string): number {
  if (tie.charId === posterId || tie.ex) return 0
  const tier = cheatedOn(tie, posterId) ? 5
    : tie.flags.isLover || tie.disposition === 'devoted' ? 3
    : tie.flags.hasCrush ? 2
    : tie.disposition === 'neutral' ? 0
    : 1
  return tier + (jealousOf(tie) ? 1 : 0)
}

/** Whether `taggerId` would tag `charId` into a thread about the reader: her friend, who knows she is dating him. */
export function wouldTag(relationships: NpcRelationshipMap | undefined, taggerId: string, charId: string): boolean {
  return feedClose(relationships, taggerId, charId)
}

/** One character with a stake under the post, and how she got into the thread. */
export interface Stakeholder {
  charId: string
  stake: number
  jealous: boolean
  cheated: boolean
  /** Who tags her in; absent for the poster's friend, who sees the post herself. */
  taggedBy?: string
}

/** The thread code plans under a post about the reader, before it is written. */
export interface AboutThread {
  posterId: string
  /** The characters who comment besides the poster, highest stake first. */
  stakeholders: Stakeholder[]
  /** How many followers comment; null when no character does and followers take it at their usual size. */
  followers: number | null
}

/** Everything the pick reads. */
export interface ThreadInput {
  posterId: string
  /** Every roster character but the poster, in roster order. */
  ties: readonly ReaderTie[]
  relationships: NpcRelationshipMap | undefined
}

/** How close two characters are, for a tie: their affinity, nothing for two strangers. */
function closeness(relationships: NpcRelationshipMap | undefined, a: string, b: string): number {
  return npcPairOf(relationships, a, b)?.affinity ?? 0
}

/**
 * Who comments under a post about the reader: up to three of the highest stakes among the
 * poster's friends, who see it themselves, and at most one girl he is cheating on, tagged in by
 * one of them who would. A tie goes to the one closer to the poster. Followers are cut to one or
 * two when any character comments.
 */
export function planAboutThread(input: ThreadInput, rand: () => number = Math.random): AboutThread {
  const { posterId, relationships } = input
  const scored = input.ties
    .filter(tie => tie.charId !== posterId)
    .map(tie => ({ tie, stake: stakeOf(tie, posterId) }))
    .filter(one => one.stake > 0)
  const ranked = (list: typeof scored): typeof scored => [...list].sort((a, b) =>
    b.stake - a.stake ||
    closeness(relationships, posterId, b.tie.charId) - closeness(relationships, posterId, a.tie.charId))
  const direct = ranked(scored.filter(one => feedClose(relationships, posterId, one.tie.charId)))
    .slice(0, MAX_STAKEHOLDERS)
  const hidden = scored.filter(one =>
    !feedClose(relationships, posterId, one.tie.charId) && cheatedOn(one.tie, posterId))

  const entry = (one: (typeof scored)[number], taggedBy?: string): Stakeholder => ({
    charId: one.tie.charId,
    stake: one.stake,
    jealous: jealousOf(one.tie),
    cheated: cheatedOn(one.tie, posterId),
    ...(taggedBy ? { taggedBy } : {})
  })

  // The first of the poster's friends, by rank, who would tag one of them; she tags the one she is closest to.
  let tagged: Stakeholder | undefined
  for (const tagger of direct) {
    const targets = hidden
      .filter(one => wouldTag(relationships, tagger.tie.charId, one.tie.charId))
      .sort((a, b) =>
        closeness(relationships, tagger.tie.charId, b.tie.charId) -
        closeness(relationships, tagger.tie.charId, a.tie.charId) || b.stake - a.stake)
    if (targets[0]) {
      tagged = entry(targets[0], tagger.tie.charId)
      break
    }
  }

  let picked = direct.map(one => entry(one))
  if (tagged) {
    const tagger = tagged.taggedBy
    // She takes the place of the lowest-ranked friend who is not the one tagging her.
    if (picked.length >= MAX_STAKEHOLDERS) {
      const out = [...picked].reverse().find(one => one.charId !== tagger && one.stake < tagged!.stake)
      picked = out ? picked.filter(one => one !== out) : picked
    }
    if (picked.length < MAX_STAKEHOLDERS) {
      picked = [...picked, tagged].sort((a, b) => b.stake - a.stake ||
        closeness(relationships, posterId, b.charId) - closeness(relationships, posterId, a.charId))
    }
  }
  return {
    posterId,
    stakeholders: picked,
    followers: picked.length > 0 ? 1 + Math.floor(rand() * 2) : null
  }
}

/** A scene's cast as one group, whoever is listed first. */
function castKey(cast: readonly string[]): string {
  return JSON.stringify([...new Set(cast)].sort())
}

/** Whether the same cast had a post about the reader in the `days` before `date`. */
export function castOnCooldown(
  posted: ReadonlyArray<{ date: number; cast: readonly string[] }>,
  cast: readonly string[],
  date: number,
  days: number
): boolean {
  const key = castKey(cast)
  return posted.some(one => one.date > date - days && castKey(one.cast) === key)
}

/**
 * Who posts about the reader this time, out of the scene's `eligible`: whoever has gone longest
 * without, never having counts as longest, a tie drawn at random. `lastPosted` is the global slot
 * of each one's newest post about him.
 */
export function nextAboutPoster(
  eligible: readonly string[],
  lastPosted: ReadonlyMap<string, number>,
  rand: () => number = Math.random
): string | null {
  if (eligible.length === 0) return null
  const when = (charId: string): number => lastPosted.get(charId) ?? Number.NEGATIVE_INFINITY
  const longest = Math.min(...eligible.map(when))
  const tied = eligible.filter(charId => when(charId) === longest)
  return tied[Math.floor(rand() * tied.length)] ?? tied[0]
}

/** A tag in written text: the @ and everything up to the next space or @. */
const TAG = /@([^\s@]+)/gu

/**
 * The written text with each `@key` turned into that character's handle and `@reader` into the
 * reader's, and who was tagged: the reader as {@link READER_TAG}, a character by charId. A key is
 * the longest known prefix of the tagged word, read without case, so trailing punctuation stays
 * as written; a word with no known key loses its @.
 */
export function convertTags(
  text: string,
  people: Readonly<Record<string, { charId: string; handle: string }>>,
  readerHandle: string
): { text: string; tags: string[] } {
  const tags: string[] = []
  const converted = text.replace(TAG, (_match, word: string) => {
    const lower = word.toLowerCase()
    for (let end = word.length; end > 0; end--) {
      const key = lower.slice(0, end)
      const rest = word.slice(end)
      if (key === READER_TAG) {
        if (!tags.includes(READER_TAG)) tags.push(READER_TAG)
        return `@${readerHandle}${rest}`
      }
      const person = Object.hasOwn(people, key) ? people[key] : undefined
      if (person) {
        if (!tags.includes(person.charId)) tags.push(person.charId)
        return `@${person.handle}${rest}`
      }
    }
    return word
  })
  return { text: converted, tags }
}

/**
 * The comment each one answers, by place in the list: one that opens with a tag answers the
 * latest earlier comment by the character tagged first, the way a reply in the thread is filed
 * under the comment it is to. Null where it answers nobody.
 */
export function answeredComments(
  comments: ReadonlyArray<{ charId?: string; text: string; tags?: readonly string[] }>
): Array<number | null> {
  return comments.map((one, index) => {
    const tagged = one.tags?.[0]
    if (!tagged || !one.text.startsWith('@') || tagged === one.charId) return null
    for (let earlier = index - 1; earlier >= 0; earlier--) {
      if (comments[earlier].charId === tagged) return earlier
    }
    return null
  })
}

/** One comment as written under a post about the reader, its tags already read. */
export interface TaggedComment {
  /** The character who wrote it; absent for a follower. */
  charId?: string
  text: string
  tags: readonly string[]
}

/**
 * The comments kept under a post about the reader, in order: the poster's own up to her cap,
 * each planned character's up to theirs, a girl tagged in only once an earlier kept comment
 * tags her, and the planned number of followers. Anyone else's is dropped.
 */
export function keepAboutComments(
  written: readonly TaggedComment[],
  thread: AboutThread,
  posterCap: number
): TaggedComment[] {
  const planned = new Map(thread.stakeholders.map(one => [one.charId, one]))
  const said = new Map<string, number>()
  const taggedSoFar = new Set<string>()
  let followers = 0
  const followerCap = thread.followers ?? Number.POSITIVE_INFINITY
  return written.filter(one => {
    if (!one.charId) {
      if (followers >= followerCap) return false
      followers++
    } else {
      const cap = one.charId === thread.posterId ? posterCap
        : planned.has(one.charId) ? STAKEHOLDER_COMMENTS : 0
      const count = said.get(one.charId) ?? 0
      if (count >= cap) return false
      if (planned.get(one.charId)?.taggedBy && !taggedSoFar.has(one.charId)) return false
      said.set(one.charId, count + 1)
    }
    one.tags.forEach(tag => taggedSoFar.add(tag))
    return true
  })
}

/**
 * The characters the post hurts, who remember it: a girl he is cheating on and the jealous,
 * among those whose comment was kept, the cheated-on first, at most {@link MAX_HURT}.
 */
export function hurtStakeholders(thread: AboutThread, commented: ReadonlySet<string>): Stakeholder[] {
  return thread.stakeholders
    .filter(one => commented.has(one.charId) && (one.cheated || one.jealous))
    .sort((a, b) => Number(b.cheated) - Number(a.cheated) || b.stake - a.stake)
    .slice(0, MAX_HURT)
}
