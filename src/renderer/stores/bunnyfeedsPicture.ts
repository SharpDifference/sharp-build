import { character, modIsOn } from '@vx/modkit/renderer'

/** The mod that puts pictures on posts, read only as plain data so Bunnyfeeds never imports it. */
const PHOTO_FEATURE = 'photo-feature'

/**
 * What the picture on a post shows, where another mod put one there and described it: read off
 * the post as plain data, so the feed can speak of the picture without that mod being installed.
 * Only a picture the feed is showing counts: none while that mod is off, still drawing, failed
 * or held back.
 */
export interface FeedPicture {
  picture?: string
  pictureWith?: string
  picturePeople?: string[]
}

export function pictureOf(post: object): FeedPicture {
  if (!modIsOn(PHOTO_FEATURE)) return {}
  const record = post as {
    ex?: Record<string, { v?: unknown; data?: unknown }>
    photo?: unknown
  }
  const slice = record.ex?.[PHOTO_FEATURE]
  // Photo keeps its picture (or an explicitly cleared null) as its slice's data.
  const photo = (slice && slice.data !== undefined ? slice.data : record.photo) as {
    scene?: unknown; with?: unknown; companions?: unknown; file?: unknown
    pending?: unknown; failed?: unknown; held?: unknown
    sceneShot?: { people?: unknown }
  } | null | undefined
  if (!photo || typeof photo.file !== 'string' || !photo.file) return {}
  if (photo.pending || photo.failed || photo.held) return {}
  if (typeof photo.scene !== 'string' || !photo.scene.trim()) return {}
  const picture = photo.scene.replace(/\s+/g, ' ').trim()
  const nameOf = (id: unknown): string[] => {
    const name = id === 'reader' ? 'the reader' : typeof id === 'string' ? character(id)?.firstName : undefined
    return name ? [name] : []
  }
  if (Array.isArray(photo.sceneShot?.people)) {
    const keys = photo.sceneShot.people.map((one: unknown) =>
      one && typeof one === 'object' && 'key' in one ? one.key : undefined)
    return { picture, picturePeople: [...new Set(keys)].flatMap(nameOf) }
  }
  const ids = Array.isArray(photo.companions) ? photo.companions : [photo.with]
  const names = [...new Set(ids)].flatMap(nameOf)
  return { picture, ...(names.length ? { pictureWith: names.join(', ') } : {}) }
}
