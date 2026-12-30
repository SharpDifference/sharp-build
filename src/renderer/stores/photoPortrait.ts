import { create } from 'zustand'
import { currentRun, gameFacts, runStale, subscribeRosterIds } from '@vx/modkit/renderer'
import type { Result } from '@vx/modkit/shared'
import { photoSwitches } from '../../shared/photoSwitches'
import type { PhotoGender } from '../../shared/photoGender'
import {
  emptyPlayerLook, playerLookFilled, rerollPlayerLook, type PlayerLook, type PlayerPortraitDraw
} from '../../shared/photoPlayerLook'
import { photoInvoke } from './photoInvoke'
import { encodePhotoWebp } from './photoWebp'

interface PortraitJob {
  pid: string
  run: object
  busy: boolean
  error: string
}

export const usePortraitJob = create<{ job: PortraitJob | null }>(() => ({ job: null }))
const edits = new Map<string, Promise<Result<unknown>>>()

/** A first roll owns the queue from its read through its save, just like a manual edit. */
async function queueLookEdit<T>(pid: string, edit: () => Promise<Result<T>>) {
  const pending = Promise.resolve(edits.get(pid)).then(edit)
  edits.set(pid, pending)
  try { return await pending }
  finally { if (edits.get(pid) === pending) edits.delete(pid) }
}

/** Keeps edits in order even if the popup closes during a save. */
export function persistPlayerLook(pid: string, look: PlayerLook) {
  filling.delete(pid)
  return queueLookEdit(pid, () => photoInvoke('savePlayerLook', [pid, look]))
}

/** Loads the last edit, including one kept while the previous popup was closing. */
export async function loadPlayerLook(pid: string) {
  await edits.get(pid)
  return photoInvoke('playerLook', [pid])
}

const filling = new Map<string, ReturnType<typeof loadPlayerLook>>()

/**
 * The look a photo draws the reader with. A look with all four portrait fields empty is rolled
 * once and saved, Draw as with it when the pronouns name no gender, so later photos keep it; a
 * look with any field filled is returned as written.
 */
export function loadOrRollPlayerLook(pid: string, gender: PhotoGender | null) {
  const pending = filling.get(pid)
  if (pending) return pending
  const work = queueLookEdit<PlayerLook | null>(pid, async () => {
    const loaded = await photoInvoke('playerLook', [pid])
    if (!loaded.ok) return loaded
    const look = loaded.data ?? emptyPlayerLook()
    if (playerLookFilled(look)) return loaded
    const drawAs = gender ?? look.drawAs ?? (Math.random() < 0.5 ? 'female' : 'male')
    const rolled: PlayerLook = { ...rerollPlayerLook(look, drawAs), ...(gender ? {} : { drawAs }) }
    const saved = await photoInvoke('savePlayerLook', [pid, rolled])
    return saved.ok ? { ...loaded, data: rolled } : saved
  })
  filling.set(pid, work)
  void work.finally(() => { if (filling.get(pid) === work) filling.delete(pid) })
  return work
}

/** Owns a draw from its first write through optional WebP storage, outside the popup. */
export async function renderPlayerPortrait(pid: string, draw: PlayerPortraitDraw): Promise<void> {
  const run = currentRun()
  const previous = usePortraitJob.getState().job
  if (previous?.busy && previous.pid === pid && previous.run === run) return
  const job: PortraitJob = { pid, run, busy: true, error: '' }
  usePortraitJob.setState({ job })
  const controller = new AbortController()
  const { signal } = controller
  const check = (): void => {
    if (runStale(run) || gameFacts().playthroughId !== pid) controller.abort()
  }
  const off = subscribeRosterIds(check)
  const timer = setInterval(check, 100)
  let error = ''
  try {
    check()
    if (signal.aborted) return
    const saved = await edits.get(pid)
    check()
    if (signal.aborted) return
    if (saved && !saved.ok) { error = saved.error.message; return }
    const result = await photoInvoke('drawPortrait', [pid, draw], signal)
    if (!result.ok) { error = result.error.message; return }
    if (photoSwitches().webp) {
      try {
        const found = await photoInvoke('readPortrait', [pid], signal)
        if (found.ok && found.data?.mime === 'image/png') {
          const bytes = await encodePhotoWebp(found.data.bytes)
          check()
          if (!signal.aborted) await photoInvoke('storePortraitWebp', [pid, result.data, bytes], signal)
        }
      } catch (err) { console.warn('[photo] kept the portrait as PNG:', err) }
    }
  } finally {
    clearInterval(timer)
    off()
    if (usePortraitJob.getState().job === job) {
      usePortraitJob.setState({ job: signal.aborted ? null : { ...job, busy: false, error } })
    }
  }
}
