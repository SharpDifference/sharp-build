import { syncComfyObjectInfoSource } from './comfyObjectInfo'
import { mkdir } from 'fs/promises'
import { appError, messageOf } from '@shared/errors'
import {
  defaultSettings,
  mergePatch,
  redactSettings,
  SETTINGS_READ,
  SETTINGS_SCHEMA_VERSION,
  SETTINGS_UNREADABLE,
  upgradeSettings
} from '@shared/settingsRules'
import type { RendererSettings, Settings, SettingsPatch } from '@shared/types'
import { getDataPath, getSettingsPath } from '../paths'
import { readValidatedJson, writeAtomicJson } from './jsonFile'
import { decryptSecret, encryptSecret } from './secrets'

/**
 * The on-disk shape: {@link Settings} with each secret as a DPAPI blob (`apiKeyEnc`,
 * `endpointApiKeyEnc`, `imageApiKeyEnc`), or as the bare string only where encryption is
 * unavailable.
 */
type SettingsFile = Omit<Settings, 'apiKey' | 'endpointApiKey' | 'imageApiKey'> & {
  apiKey?: string
  apiKeyEnc?: string
  endpointApiKey?: string
  endpointApiKeyEnc?: string
  imageApiKey?: string
  imageApiKeyEnc?: string
}

/** The codes the OS refuses a write with when the folder is not the player's to write in. */
const UNWRITABLE_CODES = new Set(['EPERM', 'EACCES', 'EROFS'])

/** Creates the runtime data root if absent. Throws a tier-3 fatal error if it cannot be created. */
export async function ensureDataDir(): Promise<void> {
  const dataPath = getDataPath()
  try {
    await mkdir(dataPath, { recursive: true })
  } catch (err) {
    const detail = `${dataPath}: ${messageOf(err)}`
    if (UNWRITABLE_CODES.has((err as NodeJS.ErrnoException).code ?? '')) {
      throw appError(
        'DATA_DIR_UNWRITABLE',
        'Venus University keeps its saves in a folder beside its own program file, and Windows will ' +
          'not let it write there — move the whole game folder somewhere you can write to, ' +
          'such as Documents, and start it again.',
        detail
      )
    }
    throw appError('DATA_DIR_UNWRITABLE', 'Could not create the data directory.', detail)
  }
}

/** Runtime settings in the on-disk shape, each secret encrypted where the keyring allows. */
function fileShapeOf(settings: Settings): SettingsFile {
  const { apiKey, endpointApiKey, imageApiKey, ...rest } = settings
  const file: SettingsFile = { ...rest, schemaVersion: SETTINGS_SCHEMA_VERSION }

  // Exactly one of the two forms, never both.
  const api = encryptSecret(apiKey)
  if (api.enc) file.apiKeyEnc = api.enc
  if (api.plain) file.apiKey = api.plain

  const endpoint = encryptSecret(endpointApiKey ?? '')
  if (endpoint.enc) file.endpointApiKeyEnc = endpoint.enc
  if (endpoint.plain) file.endpointApiKey = endpoint.plain

  const image = encryptSecret(imageApiKey ?? '')
  if (image.enc) file.imageApiKeyEnc = image.enc
  if (image.plain) file.imageApiKey = image.plain

  return file
}

/** Writes the on-disk shape atomically, as it stands. */
async function writeFileShape(file: SettingsFile): Promise<void> {
  await ensureDataDir()
  await writeAtomicJson(getSettingsPath(), file, {
    code: 'SETTINGS_UNWRITABLE',
    message: 'Could not save settings.json.'
  })
}

/** Serializes runtime settings to the on-disk shape and writes them atomically. */
async function writeSettingsFile(settings: Settings): Promise<void> {
  await writeFileShape(fileShapeOf(settings))
  syncComfyObjectInfoSource(settings)
}

/**
 * Reads `/data/settings.json` or defaults, decrypting all three secrets; a malformed,
 * wrong-version or incomplete file is a hard error. A custom endpoint's file an older build wrote
 * is upgraded and written straight back, its key blobs as they were read.
 */
export async function getSettings(): Promise<Settings> {
  const read = await readValidatedJson<SettingsFile>(getSettingsPath(), {
    ...SETTINGS_READ,
    unreadable: SETTINGS_UNREADABLE,
    // No settings file is the first-run state, not a failure.
    onMissing: defaultSettings
  })
  const { settings: candidate, upgraded } = upgradeSettings(read)
  syncComfyObjectInfoSource(candidate)
  if (upgraded) await writeFileShape(candidate)

  const {
    apiKeyEnc,
    apiKey: plain,
    endpointApiKeyEnc,
    endpointApiKey: endpointPlain,
    imageApiKeyEnc,
    imageApiKey: imagePlain,
    ...stored
  } = candidate
  return {
    ...stored,
    apiKey: decryptSecret(apiKeyEnc, plain, 'settings.json: stored apiKey'),
    endpointApiKey:
      decryptSecret(endpointApiKeyEnc, endpointPlain, 'settings.json: stored endpointApiKey') || undefined,
    imageApiKey: decryptSecret(imageApiKeyEnc, imagePlain, 'settings.json: stored imageApiKey') || undefined
  }
}

/** The settings writes so far: each one waits for them, so it reads what the last one wrote. */
let lastWrite: Promise<unknown> = Promise.resolve()

/** Runs `write` once every settings write queued before it has finished, failed or not. */
function queued<T>(write: () => Promise<T>): Promise<T> {
  const run = lastWrite.then(write, write)
  lastWrite = run.catch(() => undefined)
  return run
}

/** Records which shipped characters the player has taken off the roster. */
export function setRemovedDefaults(charIds: readonly string[]): Promise<void> {
  return queued(async () => {
    const current = await getSettings()
    await writeSettingsFile({ ...current, removedDefaults: [...charIds] })
  })
}

/** `settings:get` — settings as the renderer sees them, with no key in them. */
export async function getRendererSettings(): Promise<RendererSettings> {
  return redactSettings(await getSettings())
}

/**
 * Rewrites the stored settings as `change` leaves them, for the fields main owns (the mod
 * loader's); the renderer's patches never carry those, and `...current` in a merge keeps them.
 */
export function patchStoredSettings(change: (settings: Settings) => Settings): Promise<Settings> {
  return queued(async () => {
    const next = change(await getSettings())
    await writeSettingsFile(next)
    return next
  })
}

/** Writes `next` whole over the stored settings: a restore, once it has settled what they are. */
export function replaceSettings(next: Settings): Promise<void> {
  return queued(() => writeSettingsFile(next))
}

/** `settings:set` — merges a renderer patch over the stored settings and writes. */
export function applySettingsPatch(patch: SettingsPatch): Promise<RendererSettings> {
  return queued(async () => {
    const next = mergePatch(await getSettings(), patch)
    await writeSettingsFile(next)
    return redactSettings(next)
  })
}
