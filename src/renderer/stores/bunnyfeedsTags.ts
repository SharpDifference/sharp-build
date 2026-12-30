import { charKeyOf, type Character, type PostComment, type TimeSlot } from '@vx/modkit/shared'
import type { PostFiling } from '@vx/modkit/renderer'
import { convertTags, feedReaderHandle, READER_TAG } from '../../shared/bunnyfeedsAbout'
import { feedClose, pickTagFriend, pickTaggedPostFriend } from '../../shared/bunnyfeedsCrowd'
import { peopleByKey } from './bunnyfeedsAbout'
import { feedData, postData, readerInScenePicture } from './bunnyfeedsData'
import { readBunnyfeedsContext } from './bunnyfeedsReadContext'
import { replierOf, repliersFor, type Replier } from './bunnyfeedsReplies'

/** A poster at the slot's opening, and who the slot puts beside her. */
interface OpeningPoster {
  character: Character
  whereabouts?: { companions: { knownNames: readonly string[] } }
}

/** One poster's repliers at the opening, and the friend her post tags, if it tags one. */
export interface OpeningRepliers {
  character: Character
  charKey: string
  repliers: Replier[]
  tagged?: Replier
  /** The one more friend joining a tagged post, as she stands with the tagged friend. */
  joinerToTagged?: Replier
}

/** Who she is with this slot that sees her posts: friends and partners whose names the reader knows. */
function besideHer(poster: OpeningPoster): string[] {
  const names = poster.whereabouts?.companions.knownNames ?? []
  if (names.length === 0) return []
  const game = readBunnyfeedsContext()
  const posterId = poster.character.charId
  const known = Object.keys(game.charInfo).filter(id => game.charInfo[id].nameKnown)
  return game.chars.filter((id) => {
    const other = game.characters[id]
    return (
      !!other &&
      names.includes(other.firstName) &&
      game.charInfo[id]?.nameKnown === true &&
      !known.some(otherId => otherId !== id && game.characters[otherId]?.firstName === other.firstName) &&
      feedClose(game.npcRelationships, posterId, id)
    )
  })
}

/**
 * Who replies under each opening post besides her followers. A post that tags a friend beside her
 * gets that friend and maybe one more; any other gets the usual roll of one friend. Posts tag
 * nobody unless `tags`, while Bunnyfeeds files the opening's posts.
 */
export function planOpeningRepliers(
  posters: readonly OpeningPoster[],
  slot: { date: number; time: TimeSlot },
  tags: boolean
): OpeningRepliers[] {
  const game = readBunnyfeedsContext()
  const relationships = game.npcRelationships
  const plannedTags: Record<string, string> = Object.create(null)
  const opening = posters.map((poster) => {
    const { character } = poster
    const charKey = charKeyOf(character.firstName, character.lastName)
    const taggedId = tags ? pickTagFriend(besideHer(poster)) : null
    const tagged = taggedId ? replierOf(taggedId, character.charId, relationships) : null
    if (!taggedId || !tagged) {
      return { character, charKey, repliers: repliersFor(character.charId, relationships) }
    }
    plannedTags[character.charId] = taggedId
    const joinerId = pickTaggedPostFriend(relationships, character.charId, taggedId, game.chars)
    const joiner = joinerId ? replierOf(joinerId, character.charId, relationships) : null
    const joinerToTagged = joinerId ? replierOf(joinerId, taggedId, relationships) : null
    return {
      character,
      charKey,
      repliers: joiner ? [tagged, joiner] : [tagged],
      tagged,
      ...(joiner && joinerToTagged ? { joinerToTagged } : {})
    }
  })
  if (tags) feedData.set({ ...feedData.read(), openingTags: { ...slot, tags: plannedTags } })
  return opening
}

/**
 * Files an opening post's tag: the friend's `@key` made her handle in the post and its replies,
 * and the post marked with who it tags. Answers how many friends may reply under it: two when it
 * tags the friend it was told to, one otherwise.
 */
export function fileOpeningTag(filing: PostFiling): number {
  if (filing.reply.aboutReader === true || filing.reply.photoScenePost === true) return 1
  const opening = feedData.read().openingTags
  if (opening?.date !== filing.post.date || opening.time !== filing.post.time) return 1
  if (!Object.hasOwn(opening.tags, filing.charId)) return 1
  const { [filing.charId]: taggedId, ...tags } = opening.tags
  feedData.set({ ...feedData.read(), openingTags: { ...opening, tags } })
  if (typeof filing.reply.image === 'string' && filing.reply.image.trim()) {
    filing.post = { ...filing.post, text: filing.post.text.replace(/@(?=[^\s@])/g, '') }
    return 1
  }
  const game = readBunnyfeedsContext()
  const people = peopleByKey(game)
  const readerHandle = feedReaderHandle(game.playerFirstName)
  const post = convertTags(filing.post.text, people, readerHandle)
  if (!post.tags.includes(taggedId)) return 1
  filing.post = postData.with({ ...filing.post, text: post.text }, { ...postData.read(filing.post), tags: post.tags })
  return 2
}

/** Replies under a tagged opening post with every `@key` in them made a handle. */
export function withTagHandles(comments: readonly PostComment[]): PostComment[] {
  const game = readBunnyfeedsContext()
  const people = peopleByKey(game)
  const readerHandle = feedReaderHandle(game.playerFirstName)
  return comments.map((comment) => ({ ...comment, text: convertTags(comment.text, people, readerHandle).text }))
}

export function fileReaderPictureTag(filing: PostFiling): void {
  if (!readerInScenePicture(filing)) return
  const data = postData.read(filing.post)
  filing.post = postData.with(filing.post, {
    ...data, tags: [...new Set([...(data.tags ?? []), READER_TAG])], taggedLate: true
  })
}
