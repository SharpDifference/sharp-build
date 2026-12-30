import {
  areNpcFriends,
  npcPairOf,
  zoneOf,
  type NpcRelationshipMap,
  type CharInfo
} from '@vx/modkit/shared'

/**
 * Picks a group of friends or partners, with the poster first in the returned list: the largest
 * the cast allows up to `limit`, leaving out a group that shared a photo within the cooldown.
 */
export function pickPhotoPeople(
  cast: readonly string[],
  relationships: NpcRelationshipMap | undefined,
  limit: number,
  rand: () => number = Math.random,
  postedRecently: (group: readonly string[]) => boolean = () => false
): string[] | null {
  const people = [...new Set(cast)]
  const groups: string[][] = []
  const eligible = (a: string, b: string): boolean => canSharePhoto(relationships, a, b)

  function collect(group: string[], start: number): void {
    if (group.length === limit) {
      if (!postedRecently(group)) groups.push(group)
      return
    }
    for (let index = start; index < people.length; index++) {
      const person = people[index]
      if (group.every(member => eligible(member, person))) collect([...group, person], index + 1)
    }
  }

  for (; limit >= 2; limit--) {
    collect([], 0)
    if (!groups.length) continue
    const index = Math.floor(rand() * groups.length * limit)
    const group = groups[Math.floor(index / limit)]
    const poster = index % limit
    return [group[poster], ...group.filter((_, position) => position !== poster)]
  }
  return null
}

/** Looks up the companions in their recorded order. */
export function photoPeople<T>(ids: readonly string[], read: (id: string) => T | undefined | null): T[] {
  return ids.flatMap(id => {
    const person = read(id)
    return person ? [person] : []
  })
}

/** A group can share another picture a week later. */
export const GROUP_COOLDOWN_DAYS = 7

/** One past a week, so a weekly class rotates posters when it can. */
export const POSTER_COOLDOWN_DAYS = 8

/** Whether two characters stand as enemies. */
export function areNpcEnemies(relationships: NpcRelationshipMap | undefined, a: string, b: string): boolean {
  const pair = npcPairOf(relationships, a, b)
  return pair !== undefined && zoneOf(pair.affinity) === 'enemies'
}

/** Friends and current partners share the feed's existing duo roll. */
export function canSharePhoto(
  relationships: NpcRelationshipMap | undefined,
  a: string,
  b: string
): boolean {
  return (
    a !== b &&
    (areNpcFriends(relationships, a, b) || npcPairOf(relationships, a, b)?.dating !== undefined)
  )
}

export function photoCompanions(
  relationships: NpcRelationshipMap | undefined,
  poster: string,
  roster: readonly string[]
): string[] {
  return [...new Set(roster)].filter((id) => canSharePhoto(relationships, poster, id))
}

/** The other girl's handle on a photo, only while she and its poster are friends. */
export function photoFriendHandle(
  relationships: NpcRelationshipMap | undefined,
  posterId: string,
  friendId: string | undefined,
  charInfo: Readonly<Record<string, Pick<CharInfo, 'handle'> | undefined>>
): string | null {
  if (!friendId || friendId === posterId || !canSharePhoto(relationships, posterId, friendId)) {
    return null
  }
  return charInfo[friendId]?.handle || null
}

/** A known friend or current partner of the poster, whether in an opening or a finished scene. */
export function knownPhotoCompanion(
  relationships: NpcRelationshipMap | undefined,
  poster: string,
  charId: string,
  nameKnown: boolean | undefined
): boolean {
  return nameKnown === true && canSharePhoto(relationships, poster, charId)
}

/** The posters in a fresh random order. */
export function shuffledPhotoPeople<T>(items: readonly T[], rand = Math.random): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Every way to choose `size` of the items, in their order. */
function* groupsOf<T>(items: readonly T[], size: number, from = 0): Generator<T[]> {
  if (size === 0) { yield []; return }
  for (let i = from; i <= items.length - size; i++) {
    for (const rest of groupsOf(items, size - 1, i + 1)) yield [items[i], ...rest]
  }
}

/** The largest permitted companion group, preferring the order offered by the caller. */
export function largestPhotoCompanions<T>(
  pool: readonly T[], count: number, onCooldown: (group: readonly T[]) => boolean
): T[] {
  for (let size = Math.min(count, pool.length); size > 0; size--) {
    for (const group of groupsOf(pool, size)) {
      if (!onCooldown(group)) return group
    }
  }
  return []
}
