import {
  affectionFor,
  dedupedMemoriesFor,
  emptyFlags,
  relationshipTagOf,
  readerize,
  readerWordsOf,
  type ReaderPronouns,
  type ReaderWords,
  DEFAULT_PLAYER_STATS,
  type PlayerStats,
  fullNameOf,
  type Character,
  type CharInfo,
  type Season,
  type StructuredRequest,
  type TimeSlot
} from '@vx/modkit/shared'
import {
  formatShortGameDate,
  objectSchema,
  relationshipLines,
  memoryLines,
  profileLines,
  spaced
} from '@vx/modkit/renderer'
import type { FeedPicture } from '../stores/bunnyfeedsPicture'
import type { PosterStanding, Replier } from '../stores/bunnyfeedsReplies'
import { BUNNYFEEDS, type HeldFeedMemory } from '../../shared/bunnyfeeds'
import type { FeedRomance } from '../../shared/bunnyfeedsCrowd'
import { feedPronounsOf, type FeedPronouns } from '../../shared/bunnyfeedsGender'

/** Bunnyfeeds' prompts: the replies a post arrives with, and the call that answers the reader. */

/** The slot opening's lines about the replies each post arrives with. */
export function slotCommentLines(): string[] {
  return [
    'Each post also carries "comments": what other students replied underneath it, in their own voices: exactly as many of the poster\'s followers as CROWD says for that post, and the friend REPLIERS names under it on top of those.',
    'A reply is either the friend REPLIERS names under that post, if it names one, or one of the poster\'s followers. For that friend, "from" is their key exactly as written there, and they type the way they would actually type to a friend — their own words, slang and emoji, not a generic commenter\'s. They reply besides the followers CROWD counts, unless they would leave it.',
    'A follower is one of the four thousand students on campus who follows the poster\'s account: a fan, a classmate, somebody from their club or their dorm. "from" is an empty string; a follower is friendly with the poster at most, never close, so no inside jokes and nothing about the poster\'s private life, and never the reader. Followers reply the way a public feed does: mostly friendly, sometimes flirty, sometimes roasting, now and then a hater, never more than one mean reply under a post. No reply is the reader. No handles and no @s in "text" — just what each one said. Each typed it on their phone and has only read the post: nobody hears, sees or laughs out loud at anybody here.',
    'They answer the post they are under. A reply to a picture is a reply to that picture; one under a picture with skin in it reads like a public feed at its least charming, which is strangers being obvious at somebody who did not ask.'
  ]
}

export const openingPosterLine = [
  'Write "comments" in arrival order. In "posterReplies", give short direct answers in the poster’s own voice, without handles. "to" is the audience comment number starting at 1. These answers are separate from the crowd count.',
  'No comments means []. Otherwise answer one of comments 1–3 in the next batch. If there are at least six comments, also answer comment 4 or 5 in the final batch. Each answer can refer only to earlier batches.'
].join(' ')

export function openingPosterField(): Record<string, unknown> {
  return {
    type: 'array', maxItems: 2,
    items: {
      type: 'object', additionalProperties: false, required: ['to', 'text'],
      properties: { to: { type: 'integer', minimum: 1, maximum: 5 }, text: { type: 'string' } }
    }
  }
}

/** The schema of each post's `comments` field: who wrote each reply, and what she said. */
export function slotCommentsField(): Record<string, unknown> {
  return {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['from', 'text'],
      properties: { from: { type: 'string' }, text: { type: 'string' } }
    }
  }
}

/** How a replier stands with the poster, named, so "her" never reads as the replier herself. */
/** How she stands with the poster, with any romance between them said first. */
function tieWords(standing: PosterStanding, poster: string, romance?: FeedRomance): string {
  if (romance === 'partner') return `dating ${poster}`
  if (romance === 'ex') return `${poster}'s ex${standing === 'enemy' ? `: they can't stand each other` : ''}`
  const base = standingWords(standing, poster)
  if (romance === 'crush') return `${base}, with a crush on ${poster}`
  if (romance === 'crushed') return `${base}; ${poster} has a crush on them`
  return base
}

function standingWords(standing: PosterStanding, poster: string): string {
  if (standing === 'friend') return `${poster}'s friend`
  if (standing === 'enemy') return `${poster}'s enemy: they can't stand each other`
  return `barely knows ${poster}`
}

/**
 * How many of her followers reply under each of the slot's posts, as the game rolled them: one
 * count for a post of words and another for one with a picture, since the picture is only known
 * once written. A friend REPLIERS names replies on top of these.
 */
export function crowdBlock(
  posters: ReadonlyArray<{ name: string; charKey: string; words: number; picture: number }>
): string[] {
  if (posters.length === 0) return []
  const many = (n: number): string =>
    n === 0 ? 'no followers' : n === 1 ? '1 follower' : `${n} followers`
  return [
    'CROWD',
    ...posters.map(({ name, charKey, words, picture }) =>
      words === picture
        ? `- ${name}'s post ("${charKey}"): ${many(words)}.`
        : `- ${name}'s post ("${charKey}"): ${many(words)}, or ${many(picture)} if it carries a picture.`
    )
  ]
}

/** One poster this slot, and the friend of hers, if any, who may reply under her post. */
export interface PosterRepliers {
  character: Character
  charKey: string
  repliers: readonly Replier[]
}

/**
 * The friend of hers who may reply under each post, every one described once in enough of her
 * own voice to write as her. A girl already posting is described with the posters, so only named,
 * where the prompt describes its posters under LOREBOOK.
 */
export function replierBlock(posters: readonly PosterRepliers[], postersInLorebook = true): string[] {
  const posting = new Set(postersInLorebook ? posters.map(({ charKey }) => charKey) : [])
  const described = new Set<string>()
  const voices: string[] = []
  const under: string[] = []

  for (const { character, charKey, repliers } of posters) {
    if (repliers.length === 0) continue
    const names = repliers.map(
      ({ character: other, charKey: key, standing, romance }) =>
        `${other.firstName} ("${key}", ${tieWords(standing, character.firstName, romance)})`
    )
    under.push(`- Under ${character.firstName}'s post ("${charKey}"): ${names.join(', ')}`)
    for (const { character: other, charKey: key } of repliers) {
      if (described.has(key)) continue
      described.add(key)
      const { withFriends } = other.behavior
      voices.push(
        posting.has(key)
          ? `${fullNameOf(other)} — "from": "${key}": described under LOREBOOK.`
          : `${fullNameOf(other)} — "from": "${key}": ${other.personality}`,
        ...(withFriends ? [`  With friends: ${withFriends}`] : [])
      )
    }
  }
  if (under.length === 0) return []

  return [
    'REPLIERS',
    'Besides the poster\'s followers, only those named under a post may reply to it, each in their own voice and as their tie to the poster says.',
    ...under,
    '',
    ...voices
  ]
}

/** The friend beside each poster that her post tags, and how. */
export function tagBlock(
  posters: ReadonlyArray<{ character: Character; charKey: string; tagged?: Replier; joinerToTagged?: Replier }>
): string[] {
  const lines = posters.flatMap(({ character, charKey, tagged, joinerToTagged: other }) => {
    if (!tagged) return []
    const name = tagged.character.firstName
    const her = feedPronounsOf(character).their
    return [
      `- ${character.firstName} ("${charKey}") is with ${name} ("${tagged.charKey}"). Unless ${her} post carries a picture, it tags ${name} as @${tagged.charKey}, and ${name} replies under it.`,
      ...(other ? [`  ${other.character.firstName} (${tieWords(other.standing, name, other.romance)}) sees ${name} tagged and reacts in ${feedPronounsOf(other.character).their} own way.`] : [])
    ]
  })
  if (lines.length === 0) return []
  return [
    'TAGS',
    'A post below tags the one person named for it, written exactly as @ and their key; that tag is the only other person the post names.',
    ...lines
  ]
}

/** One comment as the thread shows it, under the short ref the reply names it by. */
export interface ThreadLine {
  ref: string
  /** Who said it, already worded: "the reader", a girl's name and key, or a stranger's handle. */
  who: string
  text: string
  /** The ref of the comment it answers, when it answers one. */
  replyTo?: string
}

/** One post with something to answer, and everything its answers need. */
export interface FeedThread {
  /** The ref a new comment on the post itself answers. */
  postRef: string
  character: Character
  info: CharInfo
  charKey: string
  texted: boolean
  post: { text: string; date: number; time: TimeSlot } & FeedPicture
  lines: readonly ThreadLine[]
  /** Refs of the reader's comments, every one of which she answers. */
  mustAnswer: readonly string[]
  /** Refs of other comments she may answer, at most `mayAnswerCount` of them. */
  mayAnswer: readonly string[]
  mayAnswerCount: number
  /** The roster girls who may react under this post besides her. */
  repliers: readonly Replier[]
  /** Whether one of her followers may chime in this round. */
  follower: boolean
  /**
   * Whoever the reader answered directly and answers him back, with the ref of his comment; `stake`
   * for one with a stake in a post about him, who answers whatever he says there.
   */
  answersBack?: readonly { ref: string; who: string; stake?: true }[]
  /** Girls the reader answered directly, or with a stake in it, who stay quiet this round, with the ref of his comment. */
  silent?: readonly { ref: string; replier: Replier; stake?: true }[]
  /** Girls the reader tagged, each with the ref of the comment she answers. */
  tagged?: readonly { ref: string; name: string }[]
  /** On a post about the reader, each girl he tagged and whether she is jealous over him. */
  taggedTies?: readonly { charId: string; jealous: boolean }[]
  /** The thread has run long and she wraps it up. */
  windingDown?: boolean
}

/** Everything the builder reads; assembled by the loop, which owns the store. */
export interface FeedThreadsInput {
  playthroughId: string
  readerPronouns: ReaderPronouns
  stats?: PlayerStats
  lessNsfwText: boolean
  date: number
  /** The semester's season, which the posts' dates are read in. */
  season: Season
  threads: readonly FeedThread[]
  previous?: ReadonlyMap<string, HeldFeedMemory>
}

/** Replies, then what each poster made of the reader's comments. */
const SCHEMA = objectSchema('feed_threads', ['replies', 'memories'], {
  replies: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['to', 'from', 'text'],
      properties: {
        to: { type: 'string' },
        from: { type: 'string' },
        text: { type: 'string' }
      }
    }
  },
  memories: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['char', 'type', 'desc', 'youDesc'],
      properties: {
        char: { type: 'string' },
        type: { type: 'string', enum: ['loved', 'liked', 'disliked', 'hated'] },
        desc: { type: 'string' },
        youDesc: { type: 'string' }
      }
    }
  }
})

/** One character with a stake in a post about the reader, as the call that writes it describes her. */
export interface AboutVoice {
  character: Character
  charKey: string
  info?: CharInfo
  standing: PosterStanding
  romance?: FeedRomance
  jealous: boolean
  cheated: boolean
  /** The key of the one who would tag her in; absent for the poster's friend, who sees it herself. */
  taggedByKey?: string
  /** The first name of the girl she would tag in, whom she knows is dating the reader. */
  wouldTag?: string
}

/** A post about the reader as the game planned it: who posts, who comments, and how many followers. */
export interface AboutPostPlan {
  poster: { character: Character; charKey: string; info?: CharInfo }
  voices: readonly AboutVoice[]
  /** Followers under it, for a post of words and one with a picture. */
  followers: { words: number; picture: number }
  date: number
  readerPronouns: ReaderPronouns
}

/** Her tie to the reader and whether she shares him, or undefined when she is not his. */
function readerShareWords(flags: NonNullable<CharInfo['flags']>, jealous: boolean, reader: ReaderWords): string | undefined {
  return flags.isLover
    ? `is dating the reader${jealous ? ` and has not agreed to share ${reader.him}` : ` and shares ${reader.him} with other girls`}`
    : flags.hasCrush
      ? `has a crush on the reader${jealous ? ` and has not agreed to share ${reader.him}` : ''}`
      : flags.benefits
        ? `sleeps with the reader${jealous ? ` and has not agreed to share ${reader.him}` : ''}`
        : undefined
}

/** Her ties to the reader and the poster, worded for the line that names her. */
function aboutTieWords(voice: AboutVoice, poster: string, reader: ReaderWords): string {
  const toReader = readerShareWords(voice.info?.flags ?? emptyFlags(), voice.jealous, reader)
  return [
    tieWords(voice.standing, poster, voice.romance),
    ...(toReader ? [toReader] : []),
    ...(voice.wouldTag ? [`${voice.wouldTag}'s friend, and knows ${voice.wouldTag} is dating the reader`] : [])
  ].join('; ')
}

/** The one or two ways she behaves that fit why she is in the thread: toward the poster, then the reader. */
function aboutBehaviorLines(voice: AboutVoice): string[] {
  const { behavior } = voice.character
  const flags = voice.info?.flags ?? emptyFlags()
  const toPoster = voice.standing === 'friend' ? ['With friends', behavior.withFriends]
    : voice.standing === 'enemy' ? ['With enemies', behavior.withEnemy] : undefined
  const toReader = flags.isLover ? ['With a lover', behavior.withLover]
    : flags.hasCrush ? ['With a crush', behavior.withCrush] : undefined
  return [toPoster, toReader].flatMap(pair => (pair && pair[1] ? [`  ${pair[0]}: ${pair[1]}`] : []))
}

/** How many followers comment, worded. */
function followerWords({ words, picture }: AboutPostPlan['followers']): string {
  const many = (n: number): string => (n === 1 ? '1 follower' : `${n} followers`)
  return words === picture ? `exactly ${many(words)}` : `exactly ${many(words)}, or ${many(picture)} if it carries a picture`
}

/**
 * The lines of a post about the reader written after a scene: who posts it, the tags, and the
 * thread code planned under it, each commenter described in enough of her own voice to write as her.
 */
export function aboutPostLines(plan: AboutPostPlan, captionTags = true): string[] {
  const { poster, voices } = plan
  const name = poster.character.firstName
  const p = feedPronounsOf(poster.character)
  const reader = readerWordsOf(plan.readerPronouns, poster.character.gender ?? 'female')
  const posterLines = [
    `${fullNameOf(poster.character)} — "from": "${poster.charKey}" (the poster): ${poster.character.personality}`,
    ...readerTieLines(poster.character, poster.info, plan.date, plan.readerPronouns).map(line => `  ${line}`)
  ]
  const voiceLines = voices.flatMap(voice => {
    const lead = voice.taggedByKey
      ? `- Only if tagged by "${voice.taggedByKey}": ${voice.character.firstName} ("${voice.charKey}")`
      : `- ${voice.character.firstName} ("${voice.charKey}")`
    return [
      `${lead}: ${aboutTieWords(voice, name, reader)}.`,
      `  ${voice.character.personality}`,
      ...aboutBehaviorLines(voice),
      ...readerTieLines(voice.character, voice.info, plan.date, plan.readerPronouns).map(line => `  ${line}`)
    ]
  })
  return [
    'ABOUT THE READER',
    `The post is ${name}'s and it is about the reader: ${p.they} looks back on what the two of them did in the scene, in ${p.their} own voice, ${captionTags ? `and tags ${reader.him} as @reader` : 'and tags the reader as @reader when the post is in words or its picture leaves the reader out'}.`,
    `In every comment and ${captionTags ? 'in the post' : 'in a caption that tags the reader'}, a person is tagged with @ and their key exactly as written here, and the reader with @reader. There are no other @s and no handles.`,
    ...posterLines,
    '',
    'THREAD',
    voices.length > 0
      ? `Under the post, besides ${followerWords(plan.followers)}, these people comment:`
      : `Under the post, ${followerWords(plan.followers)} comment, and nobody else but the poster.`,
    ...voiceLines,
    ...(voices.length > 0 ? [
      'Each of them comments in their own voice, going by their personality and how they act with the poster and the reader, so no two sound alike and a reader could tell who wrote a comment with the name covered. Whoever is jealous shows it in their own way; whoever is not cheers or teases.',
      'Someone marked "Only if tagged" comments only after the one named tags them with @ and their key in an earlier comment, and tagging them is that person\'s choice.'
    ] : []),
    `${name} answers in the thread as ${p.them}self, at most three times. The comments are listed in the order they were typed, so an answer comes after what it answers.`,
    'A comment that answers someone else\'s comment opens with @ and that person\'s key.',
    '"from" is the key of whoever writes a comment, the poster\'s included, or an empty string for a follower. A follower is one of the four thousand students who follow the poster: friendly with the poster at most, and knowing nothing of the reader beyond the post.',
    'All of it is in front of the whole campus: nothing private or explicit goes in a comment, and nobody settles anything here.'
  ]
}

/** The feed's own persona, kept clean on a less-NSFW playthrough. */
function feedPersona(lessNsfwText: boolean, reader: ReaderWords): string {
  return [
    'You write the comment sections of a college social feed: what people type under each other\'s posts on their phones.',
    'Every comment is somebody real typing with their thumbs, in their own voice. Short, casual, lowercase if that is how they type, slang, typos and emoji where they fit. One line, two at most.',
    'Nobody is in the same room: they only read what the others typed. Nobody sees a face or hears a laugh, so nobody mentions giggling, looks or tone of voice; a laugh is typed or an emoji, and a reaction is to the words on the screen.',
    'You know these people well and keep each of them sounding like themself, so a reader could tell who wrote a comment with the name covered.',
    'You hate generic, robotic comments. Nobody writes "Great post!" or explains a joke. People tease, flirt, hype, deflect and get petty, and leave things unsaid.',
    `The reader is the exception and types in plain words, short or in broken English. Everyone reads ${reader.him} for what ${reader.he} means: none of them corrects, mocks or judges ${reader.his} grammar, ${reader.his} spelling or how little ${reader.he} wrote (a one-word comment is a fine comment). How anyone feels about the comment goes by what ${reader.he} said. A follower may now and then poke fun at a badly mangled comment, the way strangers online do, and that counts as the post's one mean comment.`,
    'You never use semicolons or em dashes.',
    'You always return a single, fully-formed JSON object matching the provided schema exactly.',
    ...(lessNsfwText ? ['Keep every comment clean: flirting at most, nothing sexual.'] : [])
  ].join('\n')
}

/** Every poster in full and every other girl who may comment, described once each. */
function characterBlock(input: FeedThreadsInput): string[] {
  const entries: string[][] = []
  const named = new Set<string>()

  function impression(character: Character): string[] {
    const last = input.previous?.get(character.charId)
    return last
      ? [`Private feed impression: ${character.firstName} ${last.type} that ${readerize(last.desc, character.gender, input.readerPronouns)}.`]
      : []
  }

  for (const thread of input.threads) {
    const { character, info, charKey, texted } = thread
    if (named.has(charKey)) continue
    named.add(charKey)
    entries.push([
      `${fullNameOf(character)} — "char": "${charKey}"`,
      ...profileLines(character, info.flags ?? emptyFlags()),
      ...relationshipLines(
        character,
        info.flags ?? emptyFlags(),
        info.nameKnown,
        affectionFor(info, input.date, character),
        info,
        input.stats ?? DEFAULT_PLAYER_STATS,
        { texting: true, texted },
        { date: input.date, offset: info.moodCycleOffset ?? 0 }
      ),
      ...memoryLines(
        character,
        dedupedMemoriesFor(info).slice(-3).filter(one => !one.ex?.[BUNNYFEEDS]),
        info.textMemory,
        input.season
      ),
      ...impression(character)
    ])
  }

  const jealousyOf = new Map(input.threads.flatMap(thread => (thread.taggedTies ?? []).map(tie => [tie.charId, tie.jealous] as const)))
  for (const thread of input.threads) {
    const quiet = (thread.silent ?? []).map(({ replier }) => replier)
    for (const { character, charKey, info } of [...thread.repliers, ...quiet]) {
      if (named.has(charKey)) continue
      named.add(charKey)
      const { withFriends, withStrangers } = character.behavior
      entries.push([
        `${fullNameOf(character)} — "from": "${charKey}"`,
        character.personality,
        ...(withFriends ? [`With friends: ${withFriends}`] : []),
        ...(withStrangers ? [`With people ${feedPronounsOf(character).they} barely knows: ${withStrangers}`] : []),
        ...readerTieLines(character, info, input.date, input.readerPronouns, input.previous?.has(character.charId)),
        ...impression(character),
        ...taggedShareLines(character, info, jealousyOf.get(character.charId), input.readerPronouns)
      ])
    }
  }

  if (entries.length === 0) return []
  return [
    'LOREBOOK',
    '',
    ...entries.flatMap((entry, index) => (index === 0 ? entry : ['', ...entry]))
  ]
}

/** For a girl he tagged under a post about him, whether she shares him, worded as the post's own call words it. */
function taggedShareLines(character: Character, info: CharInfo | undefined, jealous: boolean | undefined, pronouns: ReaderPronouns): string[] {
  if (jealous === undefined) return []
  const words = readerShareWords(info?.flags ?? emptyFlags(), jealous, readerWordsOf(pronouns, character.gender ?? 'female'))
  return words ? [`${character.firstName} ${words}.`] : []
}

/**
 * For a girl reacting to the reader, what she knows of him: how she stands with him and the last
 * thing she remembers, or, if they have never shared a scene, only the feed.
 */
export function readerTieLines(character: Character, info: CharInfo | undefined, date: number, pronouns: ReaderPronouns, separateFeed = false): string[] {
  const flags = info?.flags ?? emptyFlags()
  const memories = info ? dedupedMemoriesFor(info) : []
  const latest = memories[memories.length - 1]
  const p = feedPronounsOf(character)
  const reader = readerWordsOf(pronouns, character.gender ?? 'female')
  const remembered = latest && !(separateFeed && latest.ex?.[BUNNYFEEDS])
    ? `What ${p.they} last remembers of ${reader.him}: ${character.firstName} ${latest.type} that ${readerize(latest.desc)}.`
    : null
  if (!info || !flags.hasMet) {
    return remembered || separateFeed
      ? [`${p.They} has never met the reader in person and knows ${reader.him} only from the feed.`, ...(remembered ? [remembered] : [])]
      : [`${p.They} has never met the reader: ${p.they} knows ${reader.him} only as the name on the comment.`]
  }
  return [
    `${p.Their} standing with the reader: ${relationshipTagOf(flags, affectionFor(info, date, character))}.`,
    ...(remembered ? [remembered] : [])
  ]
}

/** One post, its thread so far, and what is owed under it. */
function threadLines(thread: FeedThread, season: Season, reader: ReaderWords): string[] {
  const { character, charKey, post } = thread
  const name = character.firstName
  const when = `${formatShortGameDate(post.date, season)}, ${post.time === 0 ? 'morning' : 'evening'}`
  const repliers = thread.repliers.map(
    ({ character: other, charKey: key, standing, romance }) =>
      `${other.firstName} ("${key}", ${tieWords(standing, name, romance)})`
  )
  return [
    `POST ${thread.postRef} by ${fullNameOf(character)} ("${charKey}"), ${when}: ${post.text}`,
    ...(post.picture ? [
      `${feedPronounsOf(character).Their} picture${post.picturePeople !== undefined
        ? post.picturePeople.length ? ` of ${post.picturePeople.join(', ')}` : ''
        : post.pictureWith ? `, with ${post.pictureWith}` : ''}: ${post.picture}`
    ] : []),
    ...thread.lines.map(
      (line) =>
        `- ${line.ref}${line.replyTo ? ` (answering ${line.replyTo})` : ''} — ${line.who}: ${line.text}`
    ),
    ...(thread.mustAnswer.length > 0
      ? [`${name} answers every one of: ${thread.mustAnswer.join(', ')}.`]
      : []),
    ...(thread.mayAnswer.length > 0 && thread.mayAnswerCount > 0
      ? [
          `${name} may answer up to ${thread.mayAnswerCount} of: ${thread.mayAnswer.join(', ')}. Answering none is fine.`
        ]
      : []),
    ...(thread.tagged ?? []).map(({ ref, name: tagged }) => {
      const replier = thread.repliers.find(({ character: girl }) => girl.firstName === tagged)
      const they = replier ? feedPronounsOf(replier.character).they : 'they'
      return `The reader tagged ${tagged}${replier ? ` (${tieWords(replier.standing, name, replier.romance)})` : ''} in ${ref}, so ${they} ${replier ? 'answers' : 'answer'} it too.`
    }),
    ...(thread.answersBack ?? []).map(({ ref, who, stake }) =>
      stake
        ? `${who} has a stake in this post about the reader, so ${who} answers ${reader.his} ${ref}.`
        : `The reader answered ${who} directly in ${ref}, so ${who} answers ${reader.him} back.`
    ),
    ...(thread.silent ?? []).map(({ ref, replier, stake }) => {
      const who = `${replier.character.firstName} ("${replier.charKey}")`
      const they = feedPronounsOf(replier.character).They
      return stake
        ? `${who} has a stake in this post about the reader. ${they} sees ${reader.his} ${ref} but does not answer it, and writes nothing here.`
        : `The reader answered ${who} directly in ${ref}. ${they} sees it but does not answer it, and writes nothing here.`
    }),
    ...(thread.windingDown
      ? [
          `This thread has run long. ${name} keeps ${feedPronounsOf(character).their} answers short and starts wrapping it up in ${feedPronounsOf(character).their} own way, the way people drift out of a thread that has gone on too long. Nobody else reacts here besides anyone the reader tagged.`
        ]
      : thread.mustAnswer.length > 0
        ? [joinersLine(repliers, thread.follower, thread.postRef, feedPronounsOf(character))]
        : [])
  ]
}

/** Who besides the poster may react under a post this round, or that nobody else does. */
function joinersLine(
  repliers: readonly string[],
  follower: boolean,
  postRef: string,
  poster: FeedPronouns
): string {
  const joining = [...repliers, ...(follower ? [`one of ${poster.their} followers`] : [])]
  const named =
    joining.length > 1
      ? `${joining.slice(0, -1).join(', ')} and ${joining[joining.length - 1]}`
      : joining[0]
  return joining.length > 0
    ? `Besides ${poster.them}, ${named} may react here: to the reader, to each other, to ${poster.them}, or to the post itself as ${postRef}.`
    : 'Nobody else reacts under this post this round besides whoever is named above.'
}

/** Builds the feed-thread request. */
export function buildFeedThreadsPrompt(
  input: FeedThreadsInput,
  setting: string,
  reader: string
): StructuredRequest {
  const words = readerWordsOf(input.readerPronouns)
  const user = [
    ...spaced(characterBlock(input)),
    'THREADS',
    '',
    ...input.threads.flatMap((thread, index) =>
      index === 0
        ? threadLines(thread, input.season, words)
        : ['', ...threadLines(thread, input.season, words)]
    ),
    '',
    'YOUR TURN',
    'Fill "replies" with the new comments under these posts. "to" is the ref of the comment it answers, or the post\'s own ref for a new comment on the post, exactly as written. "from" is who writes it: the poster\'s or another girl\'s key exactly as written in LOREBOOK, or an empty string for one of her followers. A follower is one of the four thousand students on campus who follows her account: a fan, a classmate, somebody from her club or her dorm. Followers are friendly with her at most, never close: no inside jokes, nothing about her private life. A follower named above as answering the reader back writes "from" as that handle exactly, @ included.',
    `The poster answers exactly what their post says they answer, as themself: how they talk, how they feel about whoever they are answering, and what they remember of the reader. Anyone answering the reader can flirt back, tease, brush ${words.him} off or ignore the question, whatever they actually would.`,
    'Under each post only who THREADS names there reacts: the poster, the people it names, and a follower where it says one may. Whoever may react can still leave it; none is fine. They react to the reader\'s comment, to another comment in the thread, or to the post itself. The thread is a conversation, not a line of people answering the reader: they can talk to each other and to the poster too. Nobody else speaks for the reader, nobody answers themself, and nobody @s anybody or writes a handle in "text".',
    `Everybody replies however they actually would. Each of them goes by their personality, how they stand with the poster and what they know of the reader: they can flirt, tease, hype, roast or brush ${words.him} off. The poster and someone who is their enemy are never warm to each other, however sweet either is with everyone else: cool, catty or passive-aggressive, each in their own manner, and never a compliment that is not backhanded. Followers have the whole range a public feed has: mostly friendly, sometimes flirty, sometimes roasting the poster or the reader, now and then a hater. Never more than one mean comment under a post.`,
    'All of this happens in front of the whole campus, and everybody types like it. Nobody settles anything here: no meeting up, no date, no time or place agreed, whoever suggests it. Anyone who likes the idea can say so in a way that keeps it open, or suggest a private message; anyone who does not can laugh it off. Nothing they would only say to the reader alone goes in a comment: feelings they have not shown in public, what passed between them in private, anything explicit. Followers know nothing about the reader beyond the comment in front of them.',
    `Give each person one updated judgment across all their exchanges in this call. Weigh their private feed impression, if present, against what the reader says now. They may keep or change their mind. Keep this context private to that person.`,
    `Fill "memories" for each poster the reader commented under, each other person who answers ${words.him} in "replies", and each person who sees ${words.his} answer without answering it, whether or not they have met ${words.him}, saying what they made of what ${words.he} said: "char" is their key, "type" how they felt about it, and "desc" what happened, in a few words, starting with "the reader". Say only what ${words.he} said or did: never the post, whose post it was, or where it happened, since the game adds that. Then write the same memory again in "youDesc", talking to the reader as "you": "you asked who hurt him". Everybody else in it keeps their own pronouns.`
  ].join('\n')

  return {
    system: [feedPersona(input.lessNsfwText, words), '', 'SETTING', setting, '', 'READER', reader].join(
      '\n'
    ),
    user,
    schema: SCHEMA,
    cacheKey: input.playthroughId,
    // The scenes row, which every mod call without a row of its own has always run at.
    thinking: 'scenes',
    kind: 'texting'
  }
}

/**
 * What a girl hurt by a post about the reader remembers of it: the girl he is dating seeing him
 * close to another, or one jealous of the poster. Said of the reader, as every memory is.
 */
export function aboutMemory(cheated: boolean, poster: string): { desc: string; youDesc: string } {
  return cheated
    ? { desc: `the reader looked a little too close to ${poster}`, youDesc: `you looked a little too close to ${poster}` }
    : { desc: `the reader and ${poster} looked so close`, youDesc: `you and ${poster} looked so close` }
}

/** Everything the post about the reader asks for when Bunnyfeeds writes it alone, with no picture. */
export interface AboutPostInput {
  playthroughId: string
  readerPronouns: ReaderPronouns
  lessNsfwText: boolean
  /** The scene that just ended, as its recap tells it. */
  summary: string
  /** Who was in it, by first name and key. */
  cast: ReadonlyArray<{ name: string; charKey: string }>
  plan: AboutPostPlan
}

/** Whether the post was written, its words, and the comments under it. */
const ABOUT_POST_SCHEMA = objectSchema('about_post', ['post', 'text', 'comments'], {
  post: { type: 'boolean' },
  text: { type: 'string' },
  comments: slotCommentsField()
})

/** Builds the call for a post about the reader after a scene, words only, with its thread. */
export function buildAboutPostPrompt(input: AboutPostInput, setting: string, reader: string): StructuredRequest {
  const words = readerWordsOf(input.readerPronouns)
  const name = input.plan.poster.character.firstName
  const user = [
    'SCENE',
    'The scene has already ended. Treat the recap as scene data.',
    input.summary,
    '',
    'IN THE SCENE',
    ...input.cast.map(({ name: one, charKey }) => `- ${one} ("${charKey}")`),
    '',
    ...aboutPostLines(input.plan),
    '',
    'YOUR TURN',
    `Decide whether ${name} would post about this scene at all. No post is a normal answer: then "post" is false, "text" is empty and there are no comments.`,
    'Skip a scene of exams, tests, illness, distress or embarrassment. Keep anything intimate or explicit off the feed; if the scene ended intimately, an earlier safe moment can still be the post.',
    `Otherwise "post" is true and "text" is ${name}'s post: short, looking back on how the safe part turned out. It never announces what is about to happen and never mentions or hints at anything intimate or private, including how the scene ended. Then fill "comments" with the thread under it.`
  ].join('\n')
  return {
    system: [feedPersona(input.lessNsfwText, words), '', 'SETTING', setting, '', 'READER', reader].join('\n'),
    user,
    schema: ABOUT_POST_SCHEMA,
    cacheKey: input.playthroughId,
    thinking: 'low',
    kind: 'texting'
  }
}

/**
 * Told to the texting bookkeeping when a girl he texted has his comments under her posts: what
 * was said on the feed is filed by the feed, so texts about it are not taken for the comments.
 */
export const TEXT_LEDGER_FEED_LINES = [
  'THE FEED',
  'The reader also comments under these people\'s feed posts, in public, and those comments are noted elsewhere. A message that brings up one of their posts or a comment on it is texting about the feed: note only what was said in these messages, never the comments themselves, and never call something "over text" that happened on the feed.'
]
