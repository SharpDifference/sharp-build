import { BUNNYFEEDS, type HeldFeedMemory } from '../../shared/bunnyfeeds'
import { globalSlotOf, memoryStatusLine, type CharMemory, type Result, type SceneLine } from '@vx/modkit/shared'
import { addMemory, currentRun, modIsOn, modOptionOn, postVisible, recordField } from '@vx/modkit/renderer'
import { TEXT_LEDGER_FEED_LINES } from '../prompts/bunnyfeedsPrompt'
import { feedPronounsOf } from '../../shared/bunnyfeedsGender'
import { commentData, postData } from './bunnyfeedsData'
import { readBunnyfeedsContext, type BunnyfeedsContext } from './bunnyfeedsReadContext'

/** Where a held memory without a poster says it happened, as earlier test builds wrote it. */
const FEED_MEMORY_TAG = ', on the feed'

/** How a feed memory is found again to be replaced, earlier test builds' wordings included. */
const FEED_MEMORY_END = /, (on the feed|on Bunnyboard|on (?:her|his) post|under [^,]+'s post)$/

/** Where a feed memory says it happened: their own post, or the poster's they answered under. */
function whereTag(charId: string, posterId: string | undefined): string {
  if (!posterId) return FEED_MEMORY_TAG
  if (posterId === charId) {
    return `, on ${feedPronounsOf(readBunnyfeedsContext().characters[charId]).their} post`
  }
  const poster = readBunnyfeedsContext().characters[posterId]
  return poster ? `, under ${poster.firstName}'s post` : FEED_MEMORY_TAG
}

// The arrival slot moves with the memory's date when a new semester shifts the calendar.
interface Stamp { offset: number; order: number }

const stamp = recordField<Stamp | null>(BUNNYFEEDS, {
  empty: null,
  normalize(value) {
    // Older saves recorded only the slot offset.
    const offset = typeof value === 'object' && value && 'offset' in value ? value.offset : value
    const order = typeof value === 'object' && value && 'order' in value ? value.order : 0
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset > globalSlotOf(1, 0)) return null
    return { offset, order: typeof order === 'number' && Number.isSafeInteger(order) && order > 0 ? order : 0 }
  }
})

/** Order answers by creation, even when their posts are read in the opposite order after a load. */
export function orderedFeedMemories(game: BunnyfeedsContext, memories: readonly HeldFeedMemory[]): HeldFeedMemory[] {
  if (!memories.length) return []
  let order = 0
  for (const info of Object.values(game.charInfo)) {
    for (const post of info.feed ?? []) {
      for (const one of postData.read(post).heldMemories ?? []) order = Math.max(order, one.order ?? 0)
    }
    for (const memory of info.memories) {
      if (memory.ex?.[BUNNYFEEDS]) order = Math.max(order, stamp.read(memory)?.order ?? 0)
    }
  }
  return memories.map(one => ({ ...one, order: ++order }))
}

function newer(a: HeldFeedMemory, b: HeldFeedMemory): boolean {
  return a.at > b.at || (a.at === b.at && (a.order ?? 0) >= (b.order ?? 0))
}

/** Pick one impression per person for the next call, the closing and the ledger. */
function impressions(game: BunnyfeedsContext, through: number) {
  const filed = new Map<string, HeldFeedMemory>()
  const pending = new Map<string, HeldFeedMemory>()
  const due = []
  for (const [charId, info] of Object.entries(game.charInfo)) {
    for (const memory of info.memories) {
      if (!memory.ex?.[BUNNYFEEDS]) continue
      const saved = stamp.read(memory)
      const at = saved ? globalSlotOf(memory.date, 0) + saved.offset : -Infinity
      const one = { charId, at, order: saved?.order, type: memory.type, desc: memory.desc }
      const last = filed.get(charId)
      if (!last || newer(one, last)) filed.set(charId, one)
    }
    for (const post of info.feed ?? []) {
      if (!postVisible(post)) continue
      for (const one of postData.read(post).heldMemories ?? []) {
        if (one.at > through) continue
        due.push({ posterId: charId, postId: post.id, one })
        const last = pending.get(one.charId)
        if (!last || newer(one, last)) pending.set(one.charId, one)
      }
    }
  }
  for (const [id, last] of filed) {
    const next = pending.get(id)
    if (next && (last.at > next.at || (last.order && newer(last, next)))) pending.delete(id)
  }
  return { filed, pending, due }
}

export function previousFeedMemories(game: BunnyfeedsContext, through: number) {
  const { filed, pending } = impressions(game, through)
  for (const [id, one] of pending) {
    filed.set(id, { ...one, desc: one.desc + whereTag(id, one.posterId) })
  }
  return filed
}

/** An answer arriving after midnight ages with the earlier impression in its slot. */
function fileFeedMemory(one: HeldFeedMemory, date: number, run: object): Result<null> {
  const { charId, at, type, desc, posterId } = one
  const memories = readBunnyfeedsContext().charInfo[charId]?.memories ?? []
  const migrated = memories.some(memory => memory.ex?.[BUNNYFEEDS])
  for (const memory of memories) {
    const saved = stamp.read(memory)
    if (saved && globalSlotOf(memory.date, 0) + saved.offset === at) date = memory.date
  }
  const entry = stamp.with<CharMemory>(
    { date, type, desc: desc + whereTag(charId, posterId) },
    { offset: at - globalSlotOf(date, 0), order: one.order ?? 0 }
  )
  const legacy = (memory: Readonly<CharMemory>): boolean => FEED_MEMORY_END.test(memory.desc)
  return addMemory(BUNNYFEEDS, charId, entry, {
    run,
    replacing: () => true,
    ...(migrated ? {} : { replacingUnmarked: legacy })
  })
}

/** Keeps a thread's memories on one post until the slot its answers show. */
export function holdFeedMemories(
  posterId: string,
  postId: string,
  memories: readonly HeldFeedMemory[],
  run: object = currentRun()
): Result<null> {
  if (memories.length === 0) return { ok: true, data: null }
  const ordered = orderedFeedMemories(readBunnyfeedsContext(), memories)
  return postData.update({ kind: 'post', charId: posterId, postId }, data => ({
    ...data, heldMemories: [...(data.heldMemories ?? []), ...ordered]
  }), { run })
}

/** Identifies one pending memory after a reader supplied a detached copy. */
function sameHeld(a: HeldFeedMemory, b: HeldFeedMemory): boolean {
  return a.order === b.order && a.charId === b.charId && a.at === b.at && a.type === b.type &&
    a.desc === b.desc && a.posterId === b.posterId
}

/** Clear a held entry once filed or superseded. Failed writes stay pending. */
export function fileDueFeedMemories(through: number, run: object = currentRun()): void {
  const game = readBunnyfeedsContext()
  const { pending, due } = impressions(game, through)
  const failed = new Set<string>()
  for (const one of pending.values()) {
    if (!fileFeedMemory(one, game.date, run).ok) failed.add(one.charId)
  }
  for (const { posterId, postId, one } of due) {
    if (failed.has(one.charId)) continue
    postData.update({ kind: 'post', charId: posterId, postId }, data => {
      const left = (data.heldMemories ?? []).filter(entry => !sameHeld(entry, one))
      const { heldMemories: _done, ...rest } = data
      return left.length ? { ...rest, heldMemories: left } : rest
    }, { run })
  }
}

/** The closing's feed-memory announcements, with the same names and words as native memories. */
export function feedStatusLines(through: number): SceneLine[] {
  if (!modIsOn(BUNNYFEEDS) || !modOptionOn(BUNNYFEEDS, 'announce')) return []
  const game = readBunnyfeedsContext()
  return [...impressions(game, through).pending.values()].map(({ charId, type, desc, youDesc, posterId }) => {
    const character = game.characters[charId]
    const name = character && game.charInfo[charId]?.nameKnown ? character.firstName : '???'
    const where = whereTag(charId, posterId)
    // Words already said to the reader as "you" have no "the reader" left to turn, so they stand.
    if (youDesc) return memoryStatusLine(name, { type, desc: `${youDesc}${where}` })
    // An older memory has only its third-person words. Turning them into "you" reads every "him"
    // and "his" as the reader's, which is right only for a girl's memory of a reader who is he;
    // otherwise the reader is named.
    const guessable = character?.gender !== 'male' && game.readerPronouns === 'he'
    const said = guessable ? desc : desc.replace(/\bthe reader\b/gi, game.playerFirstName || 'the reader')
    return memoryStatusLine(name, { type, desc: `${said}${where}` })
  })
}

/** The texting ledger's note when one of the girls has player comments under her posts. */
export function textLedgerFeedLines(charKeys: readonly string[]): string[] {
  if (!modIsOn(BUNNYFEEDS)) return []
  const { charKeyToId, charInfo } = readBunnyfeedsContext()
  const commented = charKeys.some(key =>
    (charInfo[charKeyToId[key] ?? '']?.feed ?? []).some(post =>
      (post.comments ?? []).some(one => commentData.read(one).player)
    )
  )
  return commented ? [...TEXT_LEDGER_FEED_LINES, ''] : []
}
