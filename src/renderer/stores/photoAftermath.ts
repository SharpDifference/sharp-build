import {
  characterInfo, conversation, currentRun, isFeedContact, runStale, sendLateText, type SlotSettled
} from '@vx/modkit/renderer'
import { charKeyOf, readerGenderOf, type Character } from '@vx/modkit/shared'
import {
  aftermathActPartners, aftermathCandidates, aftermathFramings, aftermathTiming, aftermathParting, checkAftermathPhoto, type AftermathPhotoCall,
  type AftermathStay
} from '../../shared/photoAftermath'
import { genderOf } from '../../shared/photoGender'
import { playerLookFilled } from '../../shared/photoPlayerLook'
import {
  SCENE_READER_KEY, scenePhotoReader, sceneReaderPerson, type ScenePhotoShot
} from '../../shared/photoScene'
import type { ChatPhoto } from '../../shared/photoTypes'
import { canSendPhotos, noExplicitPhotos, photoNamesInSave, savePhotoState, setMessagePhoto } from './localPhotoStore'
import { currentPhotoConfiguration } from './photoConfiguration'
import { photoGame } from './photoGame'
import { photoInvoke } from './photoInvoke'
import { loadOrRollPlayerLook } from './photoPortrait'
import { photoGroupLimit } from '../../shared/photoSwitches'
import { sceneRoster } from './photoScene'
import { tellAboutDmPhotos } from './photoTipDelivery'
import { drawMessagePhoto } from './photoTurn'

const requested = new WeakMap<object, Set<string>>()
/** Scenes settled while the clock had not yet reached their aftermath's slot, by run. */
const waiting = new WeakMap<object, Map<string, SlotSettled>>()

/** Asks again for every scene still waiting on its aftermath's slot; one past it is let go. */
export function resumeAftermathPhotos(): void {
  const held = waiting.get(currentRun())
  if (held) for (const settled of [...held.values()]) requestAftermathPhoto(settled)
}

/**
 * Who stayed the night and where, as a mod that keeps stay-overs writes it on the ledger: the
 * girl he stayed with, any others, and his room or hers. Null where nobody stayed.
 */
function stayOf(ledger: SlotSettled['ledger'], cast: readonly Character[]): AftermathStay | null {
  const { stayedOverWith, alsoStayedOver, stayedOverIn } = (ledger ?? {}) as Record<string, unknown>
  if (stayedOverIn !== 'hisRoom' && stayedOverIn !== 'herRoom') return null
  const idOf = (key: unknown): string | undefined =>
    cast.find(person => charKeyOf(person.firstName, person.lastName) === key)?.charId
  const first = idOf(stayedOverWith)
  if (!first) return null
  const others = (Array.isArray(alsoStayedOver) ? alsoStayedOver : [alsoStayedOver])
    .map(idOf).filter((id): id is string => Boolean(id) && id !== first)
  return { stayed: [first, ...others], host: stayedOverIn === 'herRoom' ? first : null }
}

/**
 * After a night or time together, she texts him a picture of it. Asked once per slot, beside the
 * after-scene photo and independent of it. Her texts go out as soon as they are written, in the
 * slot right after the scene only, and the picture loads in place under them.
 */
export function requestAftermathPhoto({ before, ledger, closingCast }: SlotSettled): void {
  if (!closingCast.length || !before.playthroughId || !canSendPhotos()) return
  const summary = before.sceneSummary?.trim() || ledger?.summary?.trim()
  if (!summary) return
  const { date, time, playthroughId } = before
  const cast = closingCast.map(person => {
    const flags = characterInfo(person.charId)?.flags
    return {
      charId: person.charId,
      charKey: charKeyOf(person.firstName, person.lastName),
      partner: Boolean(flags?.isLover || flags?.benefits || flags?.hadSex)
    }
  })
  const charIds = aftermathCandidates({ acts: ledger?.acts, cast, night: time === 1 })
  // Only somebody who could text him is asked.
  const candidates = closingCast.filter(person => charIds.includes(person.charId))
  const senders = candidates.filter(person => isFeedContact(characterInfo(person.charId)))
  if (!senders.length) return
  const run = currentRun()
  const slot = `${date}:${time}`
  const slots = requested.get(run) ?? new Set<string>()
  if (slots.has(slot)) return
  const stay = stayOf(ledger, closingCast)
  // An evening that ends with everyone going home is texted about that same night, on the scene's
  // own slot, until the morning has passed.
  const tonight = time === 1 && stay === null
  // Otherwise her texts belong to the slot right after the scene, however late the request itself
  // starts, and a clock still short of it, as a held late night leaves it, keeps the scene waiting.
  const onTime = (): boolean => {
    const timing = aftermathTiming(before, photoGame())
    return tonight ? timing !== 'late' : timing === 'due'
  }
  const held = waiting.get(run) ?? new Map<string, SlotSettled>()
  waiting.set(run, held)
  const timing = aftermathTiming(before, photoGame())
  if (timing === 'early' && !tonight) {
    held.set(slot, { before, ledger, closingCast } as SlotSettled)
    return
  }
  held.delete(slot)
  if (timing === 'late') return
  slots.add(slot)
  requested.set(run, slots)
  // A clock moved back short of the slot while the call was out, as a held night's landing can,
  // puts the scene back to wait for it instead of losing it.
  const backToWaiting = (): void => {
    if (tonight || aftermathTiming(before, photoGame()) !== 'early') return
    slots.delete(slot)
    held.set(slot, { before, ledger, closingCast } as SlotSettled)
  }

  const game = photoGame()
  const live = currentPhotoConfiguration()
  const config = live?.settings
  // The engine that draws, which falls back to SDXL when an Anima model is missing.
  const engine = live?.engine ?? 'sdxl'
  void (async () => {
    const limit = photoGroupLimit()
    const lookResult = limit > 1 && config?.[engine].readerInScenePhotos
      ? await loadOrRollPlayerLook(playthroughId, readerGenderOf(game.readerPronouns))
      : null
    if (runStale(run) || !canSendPhotos()) return
    const look = lookResult?.ok ? lookResult.data : null
    const gender = readerGenderOf(game.readerPronouns) ?? look?.drawAs
    const readerDrawn = Boolean(look && gender && playerLookFilled(look))
    const call: AftermathPhotoCall = {
      engine,
      limit,
      summary,
      candidates: sceneRoster(candidates, game),
      senders: senders.map(person => person.charId),
      sexRecorded: aftermathActPartners(ledger?.acts, cast).length > 0,
      reader: { names: ['the reader', game.readerName], ...(gender ? { gender } : {}) },
      readerDrawn,
      framings: aftermathFramings(limit, readerDrawn),
      ceiling: noExplicitPhotos() ? 'suggestive' : 'explicit',
      night: stay !== null,
      partings: Object.fromEntries(senders.map(person => [person.charId, aftermathParting(
        { charId: person.charId, firstName: person.firstName, gender: genderOf(person) },
        closingCast.map(one => ({ charId: one.charId, firstName: one.firstName, gender: genderOf(one) })),
        stay, time === 1
      )]))
    }
    if (!onTime()) return backToWaiting()
    const answer = await photoInvoke('aftermathPhoto', [call])
    if (!answer.ok || runStale(run) || !canSendPhotos()) return
    if (!onTime()) return backToWaiting()
    // What was allowed may have narrowed while the model answered.
    const liveLimit = Math.min(limit, photoGroupLimit())
    const allowed: AftermathPhotoCall = {
      ...call,
      limit: liveLimit,
      ceiling: noExplicitPhotos() ? 'suggestive' : call.ceiling,
      framings: call.framings.filter(framing => liveLimit > 1 || framing !== 'together')
    }
    const picked = checkAftermathPhoto(answer.data, allowed)
    if (!picked) {
      if ((answer.data as { photo?: unknown } | null)?.photo === true) {
        // An answer that only explicit photos would let through went past the player's setting.
        const overCap = allowed.ceiling !== 'explicit' &&
          checkAftermathPhoto(answer.data, { ...allowed, ceiling: 'explicit' }) !== null
        console.log(`[photo] the aftermath photo was turned down${overCap ? ', as more than the photo setting allows' : ''}`)
      }
      return
    }
    const live = photoGame()
    const sender = live.characters[picked.sender]
    if (!sender || !isFeedContact(live.charInfo[picked.sender])) return
    // Her invitation still standing holds her texts back, so the picture they carry is not drawn.
    if (conversation(picked.sender)?.pendingHangout) return
    const together = picked.framing === 'together'
    const reader = together && look && gender
      ? scenePhotoReader(game.readerName, gender, look, engine, picked.readerClothes, picked.tier === 'explicit')
      : undefined
    if (together && !reader) return
    // Each person with their own action where the answer gave them, else the one moment for all.
    const people = picked.people?.map(person => ({
      key: person.key, description: person.action,
      ...(person.position ? { position: person.position } : {}),
      ...(person.lookingAt ? { lookingAt: person.lookingAt } : {})
    })) ?? [
      { key: sender.charId, description: picked.moment },
      ...(together ? [{ key: SCENE_READER_KEY, description: picked.moment }] : [])
    ]
    // Everyone else in it, in the answer's order: the reader, or a character who shared the night.
    const others = people.filter(person => person.key !== sender.charId).map(person => person.key)
    const companions = others.map(key => key === SCENE_READER_KEY ? reader && sceneReaderPerson(reader) : live.characters[key])
    if (companions.some(person => !person)) return
    const shot: ScenePhotoShot = {
      engine,
      framing: picked.framing,
      ...(picked.preset ? { preset: picked.preset } : {}),
      people: [people.find(person => person.key === sender.charId)!, ...people.filter(person => person.key !== sender.charId)],
      ...(reader ? { reader } : {}),
      ...(picked.people ? { place: picked.moment, poster: sender.charId } : {}),
      ...(picked.frame ? { frame: picked.frame } : {})
    }

    const named = await photoInvoke('reserveName', [playthroughId, sender, photoNamesInSave(sender.charId)])
    if (!named.ok) {
      console.warn(`[photo] no name for an aftermath photo: ${named.error.code}`, named.error.message)
      return
    }
    const file = named.data
    // Explicit photos switched off while the name was reserved stops an explicit one here.
    if (runStale(run) || !canSendPhotos() || !onTime() || people.length > photoGroupLimit() ||
      (picked.tier === 'explicit' && noExplicitPhotos())) {
      void photoInvoke('drop', [playthroughId, sender.charId, file])
        .catch(error => console.warn('[photo] could not drop an unsent aftermath photo:', error))
      if (!runStale(run) && canSendPhotos()) backToWaiting()
      return
    }
    // Her texts go out now and the picture loads in place under them, as her other photos do.
    const last = sendLateText(sender.charId, picked.texts, { run, ...(tonight ? { at: { date, time } } : {}) }).at(-1)
    if (!last) {
      console.warn(`[photo] ${sender.firstName}'s aftermath texts could not be sent, so the photo is dropped: ${file}`)
      void photoInvoke('drop', [playthroughId, sender.charId, file])
        .catch(error => console.warn('[photo] could not drop an unsent aftermath photo:', error))
      return
    }
    const photo: ChatPhoto = {
      tier: picked.tier,
      scene: picked.moment,
      file,
      pending: true,
      ...(others.length ? { companions: others } : {}),
      sceneShot: shot
    }
    if (!setMessagePhoto(sender.charId, last, photo, { run }).ok) return
    console.log(`[photo] ${sender.firstName}'s aftermath photo in DM: ${file}`)
    tellAboutDmPhotos(sender.firstName, genderOf(sender))
    // The waiting bubble is saved with its name, so a picture that lands after a reload still finds it.
    savePhotoState()
    drawMessagePhoto(sender.charId, last)
  })().catch(error => console.warn('[photo] the aftermath photo failed:', error))
}
