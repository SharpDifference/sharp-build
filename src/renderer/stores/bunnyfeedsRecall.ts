import { fallbackHandleOf, globalSlotOf, type Character, type PostComment } from '@vx/modkit/shared'
import { formatShortGameDate, postVisible } from '@vx/modkit/renderer'
import { feedDateFilter, feedDateWord } from '../../shared/bunnyfeedsDates'
import { commentData, postData, visibleFeedComments } from './bunnyfeedsData'
import { pictureOf } from './bunnyfeedsPicture'
import { readBunnyfeedsContext } from './bunnyfeedsReadContext'

// One allowance for the whole request, including scenes with several commenters.
const THREAD_CHARS = 1200
const feedWord = /\b(?:posts?|photos?|pictures?|pics?|threads?|feed)\b/i
const words = (text: string): string[] => text.toLowerCase().match(/['’]s\b|@?[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*/gu) ?? []

/** Match a poster by an unambiguous name or handle next to the feed reference. */
function postersIn(query: string, people: readonly Character[], handles: Record<string, string>) {
  let longest = 1
  const aliases = new Map<string, string | null>()
  for (const person of people) {
    const { charId, firstName, lastName } = person
    for (const name of [firstName, [firstName, lastName].join(' '), '@' + handles[charId]]) {
      const parts = words(name)
      longest = Math.max(longest, parts.length)
      const key = parts.join(' ')
      if (key) aliases.set(key, aliases.has(key) && aliases.get(key) !== charId ? null : charId)
    }
  }
  const tokens = words(query.replaceAll('’', "'"))
  const ids = new Set<string>()
  const mentioned = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    let end = i + 1
    for (let j = i + 2; j <= Math.min(tokens.length, i + longest); j++) {
      if (aliases.has(tokens.slice(i, j).join(' '))) end = j
    }
    const id = aliases.get(tokens.slice(i, end).join(' '))
    if (id) mentioned.add(id)
    const before = tokens.slice(Math.max(0, i - 2), i).join(' ')
    const after = tokens.slice(end, end + 5)
    const possessive = after[0] === "'s"
    const bare = tokens[i].startsWith('@') || /(?:^| )(?:on|under|about)$/.test(before)
    const subject = possessive ? after.slice(1) : bare ? after.slice(0, 1) : []
    const byName = /^(?:posts?|photos?|pictures?|threads?|pics?) (?:by|from)$/.test(before)
    if (id && (byName || subject.some(word => feedWord.test(word)))) ids.add(id)
    i = end - 1
  }
  return { posters: [...ids], mentioned }
}

function shorten(text: string, limit: number): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= limit ? line : line.slice(0, limit - 1) + '…'
}

interface ThreadLine {
  text: string
  own: boolean
}

interface Thread {
  score: number
  slot: number
  recent: boolean
  header: string
  caption: string
  photo: string
  comments: ThreadLine[]
}

/** Public comments by the present speakers, their parents and direct answers. */
function exchange(shown: PostComment[], participants: Set<string>, covered: Set<string>): ThreadLine[] {
  const byId = new Map(shown.map(c => [c.id, c]))
  const own = new Set(shown.filter(c => participants.has(commentData.read(c).charId ?? '')))
  const parents = new Set([...own].map(c => commentData.read(c).replyTo))
  const speaker = (c: PostComment): string => commentData.read(c).player ? 'reader' : '@' + c.handle
  const lines: ThreadLine[] = []
  for (const c of shown) {
    if (covered.has(c.id)) continue
    const data = commentData.read(c)
    const parent = byId.get(data.replyTo ?? '')
    const direct = parent && own.has(parent)
    if (!own.has(c) && !parents.has(c.id) && !direct) continue
    // A player reply still waiting for its answer hasn't been read yet.
    if (data.player && !parents.has(c.id)) continue
    if (parent && commentData.read(parent).player && !parents.has(parent.id)) continue
    const target = parent && (!data.player || direct) ? ' → ' + speaker(parent) : ''
    lines.push({ text: speaker(c) + target + ': ' + c.text, own: own.has(c) })
  }
  return lines
}

const personal = /\b(?:your\b(?:\s+[\w-]+){0,3}\s+(?:posts?|photos?|pictures?|pics?|feed)|you (?:post(?:ed)?|shared|uploaded)|did you post)\b/i
const discussion = /\b(?:what did you mean|remarks?|comments?|commented|reply|replied|joke|joked|jealous|arguing|teasing|teased|tease)\b/i
const filler = new Set([
  'what that your about with were have under said last latest this there remember posted shared',
  'uploaded yesterday today night morning evening afternoon week days when mean made from still',
  'online semester earlier tell those which really think talking please could would gave giving',
  'seeing public publicly bunnyfeeds both just again something them anything posts look saying',
  'also happened talk explain more then back some other thing someone being first second posting',
  'commenting answer replies replying went recent sent'
].join(' ').split(' '))

interface Coverage {
  posts: Set<string>
  comments: Set<string>
}

/** One visible thread per poster, shared across the whole cast. */
export function feedRecall(cast: readonly Character[], query: string, coverage?: () => Coverage): string[] {
  if (!cast.length || !(feedWord.test(query) || personal.test(query) || discussion.test(query))) return []
  // A picture in a private chat is not evidence of a public post.
  if (/\b(?:dms?|texts?|texted|messaged|privately|private|inbox)\b/i.test(query)) return []
  const publicPost = /\b(?:posts?|posted|posting|feed|bunnyfeeds|uploaded|publicly|under|comments?|commented|replied)\b/i.test(query)
  const mentionsPhoto = /\b(?:photos?|pictures?|pics?)\b/i.test(query)
  if (mentionsPhoto && !publicPost) return []
  const aboutReader = /\babout me\b/i.test(query)
  const showsReader = mentionsPhoto && /\b(?:of me|of us|with me)\b/i.test(query)
  const { characters, charInfo, calendar, date, time, heldSlot } = readBunnyfeedsContext()
  const people = Object.values(characters)
  const handles = Object.fromEntries(people.map(c =>
    [c.charId, charInfo[c.charId]?.handle ?? fallbackHandleOf(c.firstName, c.lastName)]))
  const { posters, mentioned } = postersIn(query, people, handles)
  const label = (day: number): string => formatShortGameDate(day, calendar.season)
  const dated = feedDateFilter(query, date, label)
  const topics = new Set(words(query).filter(w => w.length > 3 && !w.startsWith('@') &&
    !(dated && feedDateWord(w)) && !feedWord.test(w) && !discussion.test(w) && !filler.has(w)))
  for (const person of people) {
    for (const word of words(person.firstName + ' ' + person.lastName)) topics.delete(word)
  }

  const own = !posters.length && personal.test(query) && !/\byour (?:comment|reply|remark)\b/i.test(query)
  const indirect = !posters.length && !own
  if (own) {
    const addressed = cast.length === 1 ? cast : cast.filter(c =>
      mentioned.has(c.charId) && words(query)[0] === words(c.firstName)[0])
    if (addressed.length !== 1 || (!dated && !topics.size && !aboutReader && !showsReader)) return []
    posters.push(addressed[0].charId)
  } else if (indirect) {
    // A remark without a poster needs distinctive words from the interaction.
    if (!discussion.test(query) || !topics.size || (!mentioned.size && topics.size < 2)) return []
    posters.push(...(mentioned.size ? mentioned : Object.keys(charInfo)))
  }

  // Only a question about a single day and one poster can return both halves.
  const both = dated && !indirect && posters.length === 1 && !topics.size &&
    !/\blast (?:week|weekend|semester)\b/i.test(query)
  const covered = coverage?.() ?? { posts: new Set<string>(), comments: new Set<string>() }
  const now = globalSlotOf(date, time)
  const rank = (a: Pick<Thread, 'score' | 'slot'>, b: Thread): number =>
    Number(a.slot < 0) - Number(b.slot < 0) || b.score - a.score || b.slot - a.slot
  const blocks: Thread[] = []
  for (const id of posters) {
    if (!characters[id]) continue
    const speakers = cast.filter(c => own ? c.charId === id : c.charId !== id)
    if (!speakers.length) continue
    const choices = new Map<number, Thread>()
    for (const post of charInfo[id]?.feed ?? []) {
      const slot = globalSlotOf(post.date, post.time)
      if (slot > (heldSlot ?? now) || (dated && !dated(post)) || !postVisible(post)) continue
      if (aboutReader && !postData.read(post).aboutReader) continue
      const shown = visibleFeedComments(post.comments, now, heldSlot)
      const participants = speakers.filter(c => own || shown.some(line => commentData.read(line).charId === c.charId))
      if (!participants.length) continue
      const ids = new Set(participants.map(c => c.charId))
      const { picture, picturePeople, pictureWith } = pictureOf(post)
      if (showsReader && !picturePeople?.includes('the reader') && !pictureWith?.split(', ').includes('the reader')) continue
      const subject = new Set(words([post.text, picture].join(' ')))
      const remarks = new Set(shown.flatMap(c => ids.has(commentData.read(c).charId ?? '') ? words(c.text) : []))
      const overlap = (tokens: Set<string>): number => [...topics].filter(w => tokens.has(w)).length
      const said = overlap(remarks)
      const score = overlap(subject) + said
      if (indirect && (mentioned.size ? score < 1 : said < 2)) continue
      if (!indirect && topics.size && !score) continue
      if (post.date < 0 && !dated && !score && !aboutReader && !showsReader) continue
      // Feeds are oldest first. The last match wins a tie within one slot.
      const key = both ? post.time : 0
      const best = choices.get(key)
      if (best && rank({ score, slot }, best) > 0) continue
      const recent = covered.posts.has(post.id)
      const names = picturePeople?.join(', ') ?? [characters[id].firstName, pictureWith].filter(Boolean).join(', ')
      const photo = picture && !recent ? 'Photo (' + names + '): ' + picture : ''
      const who = participants.map(c => c.firstName + ' (@' + handles[c.charId] + ')').join(', ')
      const header = 'Post by ' + characters[id].firstName + ' (@' + handles[id] + '), ' +
        label(post.date) + (post.time ? ' evening' : ' day') + (own ? '' : ' — commented by ' + who)
      const comments = exchange(shown, ids, covered.comments)
      choices.set(key, { header, caption: recent ? '' : post.text, photo, comments, score, slot, recent })
    }
    // Rank before suppressing a recent post so its older neighbour cannot take its place.
    const newest = [...choices.values()].sort(rank)[0]
    if (!newest) continue
    for (const best of choices.values()) {
      // A calendar date can occur again across semesters.
      if (Math.floor(best.slot / 2) !== Math.floor(newest.slot / 2)) continue
      if (!best.recent || (!own && best.comments.length)) blocks.push(best)
    }
    if (!indirect && blocks.length === 2) break
  }
  if (!blocks.length) return []
  const selected = indirect ? blocks.sort(rank).slice(0, 1) : blocks
  const heading = 'PUBLIC FEED INTERACTIONS'
  const limit = Math.floor((THREAD_CHARS - heading.length) / selected.length) - 1
  return [heading, ...selected.map(block => renderThread(block, limit))]
}

/** Keep the speaker's newest comments first when space runs short, then restore reading order. */
function renderThread({ header, caption, photo, comments }: Thread, limit: number): string {
  const context = [shorten(header, 110), shorten(caption, limit / 5), shorten(photo, limit / 6)].filter(Boolean)
  let room = limit - context.join('\n').length
  const kept = new Map<ThreadLine, string>()
  const newest = [...comments].reverse()
  for (const line of newest.sort((a, b) => Number(b.own) - Number(a.own))) {
    if (room < 50) break
    const text = shorten(line.text, Math.min(room - 1, 160))
    kept.set(line, text)
    room -= text.length + 1
  }
  return [...context, ...comments.map(line => kept.get(line)).filter(Boolean)].join('\n')
}
