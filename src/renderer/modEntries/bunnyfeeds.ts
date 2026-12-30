import { BUNNYFEEDS } from '../../shared/bunnyfeeds'
import {
  globalSlotOf,
  registerPostCarry,
  readerWordsOf,
  type Character,
  type PostComment,
  type SocialPost,
  charKeyOf
} from '@vx/modkit/shared'
import {
  formatShortGameDate,
  ownsPostComments,
  postVisible,
  registerHooks,
  type OptionPreviewProps,
  type PostCommentsProps
} from '@vx/modkit/renderer'
import { createElement, lazy, Suspense } from 'react'
import {
  crowdBlock,
  replierBlock,
  tagBlock,
  openingPosterField,
  openingPosterLine,
  slotCommentLines,
  slotCommentsField
} from '../prompts/bunnyfeedsPrompt'
import { fileOpeningTag, fileReaderPictureTag, planOpeningRepliers, withTagHandles } from '../stores/bunnyfeedsTags'
import {
  lateRepliersFor,
  planLateCrowds,
  planSlotCrowds,
  rollFeedComments,
  replierOf,
  writtenComments
} from '../stores/bunnyfeedsReplies'
import { feedStatusLines, fileDueFeedMemories, textLedgerFeedLines } from '../stores/bunnyfeedsMemory'
import { feedRecall } from '../stores/bunnyfeedsRecall'
import { settleFeedReadMark, unreadFeedNotesOf } from '../stores/bunnyfeedsNotes'
import { readBunnyfeedsContext } from '../stores/bunnyfeedsReadContext'
import { carriedThread, commentData, postData, readerInScenePicture, visibleFeedComments } from '../stores/bunnyfeedsData'
import { pickReaderTagFriend } from '../../shared/bunnyfeedsCrowd'
import { READER_TAG } from '../../shared/bunnyfeedsAbout'
import { feedPronounsOf } from '../../shared/bunnyfeedsGender'
import { pictureOf } from '../stores/bunnyfeedsPicture'
import {
  aboutCommentsBy,
  aboutLinesFor,
  aboutOn,
  mayPostAbout,
  legacyAboutLinesFor,
  photoBeforeAboutPosts,
  fileAboutPost,
  forgetAboutPlans,
  requestAboutPost
} from '../stores/bunnyfeedsAbout'

// Loaded on first draw, so registering the mod pulls in no screen code.
const screens = (): Promise<typeof import('../components/BunnyfeedsThread')> =>
  import('../components/BunnyfeedsThread')
const LazyPreview = lazy(() => screens().then((module) => ({ default: module.FeedPreview })))
const LazyPill = lazy(() => screens().then((module) => ({ default: module.CommentPill })))
const notifications = (): Promise<typeof import('../components/BunnyfeedsNotifications')> =>
  import('../components/BunnyfeedsNotifications')
const LazyNotes = lazy(() =>
  notifications().then((module) => ({ default: module.FeedNotificationsPage }))
)
const LazyMarkAll = lazy(() =>
  notifications().then((module) => ({ default: module.MarkAllFeedNotes }))
)

/** Notifications, drawn once its code has loaded. */
function FeedNotificationsView(): ReturnType<typeof createElement> {
  return createElement(Suspense, { fallback: null }, createElement(LazyNotes))
}

const LazyFaces = lazy(() =>
  import('../components/BunnyfeedsFaces').then((module) => ({ default: module.FacesPreview }))
)

/** The faces option's preview on the Mods screen, drawn once its code has loaded. */
function FacesPreviewView(props: OptionPreviewProps): ReturnType<typeof createElement> {
  return createElement(Suspense, { fallback: null }, createElement(LazyFaces, props))
}

/** Mark all as read, over Notifications, drawn once its code has loaded. */
function MarkAllView(): ReturnType<typeof createElement> {
  return createElement(Suspense, { fallback: null }, createElement(LazyMarkAll))
}

/** The thread's preview under a post, drawn once its code has loaded. */
function FeedPreviewView(props: PostCommentsProps): ReturnType<typeof createElement> {
  return createElement(Suspense, { fallback: null }, createElement(LazyPreview, props))
}

/** The comment count beside the post's like, drawn once its code has loaded. */
function CommentPillView(props: PostCommentsProps): ReturnType<typeof createElement> {
  return createElement(Suspense, { fallback: null }, createElement(LazyPill, props))
}

/** How many of her newest posts a prompt with her in it is shown. */
const RECENT_POSTS = 2

function recentCoverage(cast: readonly Character[]) {
  const { charInfo } = readBunnyfeedsContext()
  const posts = new Set<string>()
  const comments = new Set<string>()
  for (const { charId } of cast) {
    for (const post of (charInfo[charId]?.feed ?? []).filter(postVisible).slice(-RECENT_POSTS)) posts.add(post.id)
    for (const { comment } of aboutCommentsBy(charId, RECENT_POSTS)) comments.add(comment.id)
  }
  return { posts, comments }
}

/**
 * Her newest posts as the feed shows them, with the picture on each, and under each what the
 * reader said there and what she answered: so a girl he talks to knows what she posted and what
 * he wrote under it.
 */
function recentPostLines(characters: readonly Character[]): string[] {
  const { charInfo, characters: everyone, date, time, heldSlot, calendar, readerPronouns } = readBunnyfeedsContext()
  return characters.flatMap((character) => {
    const posts = (charInfo[character.charId]?.feed ?? [])
      .filter(postVisible)
      .slice(-RECENT_POSTS)
    const name = character.firstName
    const reader = readerWordsOf(readerPronouns, character.gender ?? 'female')
    const said = (post: SocialPost): PostComment[] =>
      visibleFeedComments(post.comments, globalSlotOf(date, time), heldSlot)
    // What she said under other people's posts about the reader, so she knows where a memory of it came from.
    const elsewhere = aboutCommentsBy(character.charId, RECENT_POSTS).map(({ posterId, comment }) =>
      `${name} commented under ${everyone[posterId]?.firstName ?? 'someone'}'s post about the reader: "${comment.text}"`)
    return [
      ...(posts.length > 0 ? [`${name}'s latest feed posts, which everyone can see:`] : []),
      ...posts.flatMap((post) => {
        const shown = said(post)
        const hers = shown.filter(
          (one) =>
            commentData.read(one).charId === character.charId &&
            shown.some((his) => commentData.read(his).player && his.id === commentData.read(one).replyTo)
        )
        // Only what she has answered where everyone can see: a comment still waiting on her
        // answer is one she has not read yet, in texts or in person either.
        const answered = new Set(hers.map((one) => commentData.read(one).replyTo))
        const his = shown.filter((one) => commentData.read(one).player && answered.has(one.id))
        const { picture, pictureWith, picturePeople } = pictureOf(post)
        const pictured = picturePeople?.join(', ') ??
          [feedPronounsOf(character).them, pictureWith].filter(Boolean).join(' and ')
        return [
          `- ${formatShortGameDate(post.date, calendar.season)}: "${post.text}"`,
          // The picture on it, where one is showing: she knows what she posted, not just its words.
          ...(picture ? [`  With a photo${pictured ? ` of ${pictured}` : ''}: ${picture}`] : []),
          ...aboutLines(post, shown, everyone, reader.him),
          ...his.map((one) => `  The reader commented: "${one.text}"`),
          ...hers.map((one) => `  ${name} answered ${reader.him}: "${one.text}"`)
        ]
      }),
      ...elsewhere
    ]
  })
}

/** On her post about the reader: that it tags him, and who with a stake in it commented under it. */
function aboutLines(
  post: SocialPost,
  shown: readonly PostComment[],
  everyone: Readonly<Record<string, Readonly<Character>>>,
  him: string
): string[] {
  const data = postData.read(post)
  if (!data.aboutReader) return []
  const stake = new Set(data.stakeholders ?? [])
  const names = [...new Set(shown.flatMap((one) => {
    const charId = commentData.read(one).charId
    return charId && stake.has(charId) && everyone[charId] ? [everyone[charId]!.firstName] : []
  }))]
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]
  return [`  It is about the reader${data.tags?.includes(READER_TAG) ? ` and tags ${him}` : ''}${who ? `; ${who} commented under it` : ''}.`]
}

/** The thread call, loaded the first time it is needed. */
function threads(): Promise<typeof import('../stores/bunnyfeedsThreads')> {
  return import('../stores/bunnyfeedsThreads')
}

/** Files the memories due by the next slot and asks for any answers still owed. */
function settleFeed(): void {
  const { date, time } = readBunnyfeedsContext()
  fileDueFeedMemories(globalSlotOf(date, time) + 1)
  void threads().then((module) => module.armFeedThreads('next'))
}

/** Whether Bunnyfeeds is the mod drawing post comments, and so the one asking for them. */
function writesComments(): boolean {
  return ownsPostComments(BUNNYFEEDS)
}

interface ScenePostComments {
  request: AbortSignal
  cast: readonly Character[]
  date: number
  aboutReader: boolean
  readerCandidate: boolean
}

const readerTagReplies = new WeakMap<AbortSignal, string>()

/**
 * The friend and crowd blocks for a post asked for outside the slot's opening, one entry for each
 * character who may write it, as the opening's own posters get them. A post no follower would
 * answer still gets one of her friends.
 */
function latePostLines(posters: readonly Character[], scene?: ScenePostComments): string[] {
  if (posters.length === 0) return []
  const game = readBunnyfeedsContext()
  const { npcRelationships } = game
  const planned = planLateCrowds(posters.map(character => character.charId))
  const entries = posters.map(character => {
    const plan = planned.get(character.charId)!
    return {
      character,
      charKey: charKeyOf(character.firstName, character.lastName),
      plan,
      repliers: lateRepliersFor(character.charId, npcRelationships, plan.picture === 0)
    }
  })
  const poster = entries[0]
  const friends = scene?.readerCandidate ? game.chars.filter(id => {
    const character = game.characters[id]
    const info = game.charInfo[id]
    return character && info?.nameKnown && mayPostAbout(character, info, game.date)
  }) : []
  const joining = scene?.readerCandidate ? pickReaderTagFriend(npcRelationships, poster.character.charId, friends) : null
  const readerFriend = joining ? replierOf(joining, poster.character.charId, npcRelationships) : null
  let readerLine: string[] = []
  if (scene && joining && readerFriend && !poster.repliers.some(one => one.character.charId === joining)) {
    readerTagReplies.set(scene.request, joining)
    poster.repliers.push(readerFriend)
  }
  if (readerFriend) {
    readerLine = [`If the picture shows the reader, ${readerFriend.character.firstName} ("${readerFriend.charKey}") replies too. They are friends with the poster and the reader.`]
  }
  const repliers = replierBlock(entries, false)
  const crowd = crowdBlock(entries.map(({ character, charKey, plan }) => ({ name: character.firstName, charKey, ...plan })))
  return ['', ...repliers, ...readerLine, ...(repliers.length > 0 ? [''] : []), ...crowd]
}

registerHooks(BUNNYFEEDS, {
  prompts: {
    // On a continuation the summary and transcript follow the current action.
    scene: {
      lines: ({ cast, query }) => [
        ...recentPostLines(cast),
        ...feedRecall(cast, query.split('\n', 1)[0], () => recentCoverage(cast))
      ]
    },
    dm: { lines: ({ character }) => recentPostLines([character]) },
    // The replies each post arrives with, asked for while Bunnyfeeds draws the comments.
    'slot-posts': {
      lines: (ctx) => {
        if (!writesComments()) return []
        const { posters, scenePost } = ctx as typeof ctx & { scenePost?: ScenePostComments }
        let about: string[] = []
        if (posters?.[0] && aboutOn()) {
          if (scenePost?.aboutReader) about = aboutLinesFor(posters[0], scenePost.cast, scenePost.request, scenePost.date)
          else if (!scenePost && !photoBeforeAboutPosts()) about = legacyAboutLinesFor(posters)
        }
        if (about.length) return about
        return [
          ...slotCommentLines(),
          ...(scenePost ? [] : [openingPosterLine]),
          ...latePostLines(posters ?? [], scenePost)
        ]
      },
      fields: (): Record<string, unknown> =>
        writesComments() ? { comments: slotCommentsField(), posterReplies: openingPosterField() } : {},
      required: () => (writesComments() ? ['comments', 'posterReplies'] : [])
    },
    // Comments under her posts are the feed's, not her texts'.
    'text-ledger': { lines: ({ charKeys }) => textLedgerFeedLines(charKeys) }
  },

  // The feed memories the next slot files, with its answers, in the slot's closing report.
  slotStatusLines: ({ nextSlot }) => feedStatusLines(nextSlot),

  requests: {
    dm: (request, { character, newMessage }) => {
      const lines = feedRecall([character], newMessage, () => recentCoverage([character]))
      return lines.length ? { ...request, user: [...lines, '', request.user].join('\n') } : request
    },
    // The roster girls who may reply under each of the slot's posts, described in their own voices.
    'slot-intro': (request, { input }) => {
      const opening = planOpeningRepliers(input.posters, { date: input.date, time: input.time }, writesComments())
      const repliers = [...replierBlock(opening), ...tagBlock(opening).flatMap((line, i) => (i === 0 ? ['', line] : [line]))]
      // How many reply under each post, rolled now so the call writes those and no more.
      const planned = writesComments()
        ? planSlotCrowds(input.posters.map(({ character }) => character.charId))
        : new Map<string, { words: number; picture: number }>()
      const crowd = crowdBlock(
        input.posters.flatMap(({ character }) => {
          const plan = planned.get(character.charId)
          return plan
            ? [
                {
                  name: character.firstName,
                  charKey: charKeyOf(character.firstName, character.lastName),
                  ...plan
                }
              ]
            : []
        })
      )
      const block = [...repliers, ...(repliers.length > 0 && crowd.length > 0 ? [''] : []), ...crowd]
      if (block.length === 0) return request
      const at = request.user.lastIndexOf('YOUR TURN')
      const text = [...block, ''].join('\n')
      const user =
        at >= 0
          ? `${request.user.slice(0, at)}${text}\n${request.user.slice(at)}`
          : `${request.user}\n\n${text}`
      return { ...request, user }
    }
  },

  // Held memories whose answers show next slot are filed now, so the boundary save carries them;
  // then whatever the phone-close call never answered is asked for.
  // A scene with others in it may end in a post about the reader.
  slotSettled: (ctx) => {
    settleFeed()
    requestAboutPost(ctx)
  },

  // A post about the reader sorts among its slot's posts by when it was filed.
  postOutAt: (post) => postData.read(post).outAt,

  // Files the replies too. A post another mod is putting a picture on (its "image") draws more.
  fileFeedPost: (filing) => {
    if (!writesComments()) return
    if (fileAboutPost(filing)) return
    fileReaderPictureTag(filing)
    const reply = filing.reply as { comments?: unknown; image?: unknown }
    const picture = typeof reply.image === 'string' && reply.image.trim() !== ''
    const openingFriends = fileOpeningTag(filing)
    const request = filing.reply.scenePostRequest
    const extra = request instanceof AbortSignal ? readerTagReplies.get(request) : undefined
    const ownerReplies = request || filing.reply.photoScenePost ? undefined : filing.reply.posterReplies
    const written = writtenComments(reply.comments, filing.charId, ownerReplies)
    const readerTagged = readerInScenePicture(filing)
    const normal = extra && !readerTagged ? written.filter(one => one.charId !== extra) : written
    const rolled = rollFeedComments(filing.charId, normal, picture, openingFriends + Number(!!extra && readerTagged))
    const comments = openingFriends > 1 ? withTagHandles(rolled) : rolled
    if (comments.length > 0) filing.post = { ...filing.post, comments }
  },

  // The threads under each post, and the comment count beside its like.
  postComments: {
    View: FeedPreviewView,
    Action: CommentPillView,
    // His own, a roster girl's, and every reply: comments only Bunnyfeeds writes.
    claims: (comment) => Boolean(commentData.read(comment).player || commentData.read(comment).charId || commentData.read(comment).replyTo)
  },

  // What each choice of followers' faces looks like, under the choice on the Mods screen.
  optionPreviews: { faces: FacesPreviewView },

  // Every reply to his comments, beside the feed in Updates, counting what he has not seen.
  updatesTab: {
    id: 'notifications',
    word: 'Notifications',
    Page: FeedNotificationsView,
    Action: MarkAllView,
    unread: unreadFeedNotesOf
  },

  gameEntered: () => {
    forgetAboutPlans()
    settleFeedReadMark()
    void threads().then((module) => module.resetFeedThreads())
  }
})

// New Game+ moves her posts onto the next semester's clock; a thread's last round and its held
// memories move with them, as the game moves the comments. Runs with the mod off too.
registerPostCarry(BUNNYFEEDS, carriedThread)
