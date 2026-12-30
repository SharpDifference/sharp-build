import { beforeEach, expect, it, vi } from 'vitest'
import { comfyModelFiles, type ComfyModelFolder } from '@vx/modkit/main'
import { forgetExternalObjectInfo } from '../src/main/services/comfyObjectInfo'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../src/main/services/settingsService', () => ({
  getSettings: async () => ({ comfySource: 'external', comfyUrl: 'http://localhost:8188' })
}))

beforeEach(forgetExternalObjectInfo)

it('reads each folder from its loader, sharing the listing until refreshed', async () => {
  const folders = {
    checkpoints: ['CheckpointLoaderSimple', 'ckpt_name'],
    loras: ['LoraLoader', 'lora_name'],
    diffusion_models: ['UNETLoader', 'unet_name'],
    text_encoders: ['CLIPLoader', 'clip_name'],
    vae: ['VAELoader', 'vae_name']
  } satisfies Record<ComfyModelFolder, [string, string]>
  let suffix = '.safetensors'
  const fetch = vi.fn(async () => Response.json(Object.fromEntries(
    Object.entries(folders).map(([folder, [loader, input]]) => [
      loader, { input: { required: { [input]: [[`sub/${folder}${suffix}`, `a${suffix}`]] } } }
    ])
  )))
  vi.stubGlobal('fetch', fetch)
  try {
    for (const folder of Object.keys(folders) as ComfyModelFolder[]) {
      expect(await comfyModelFiles(folder)).toEqual(['a.safetensors', `sub/${folder}.safetensors`])
    }
    expect(fetch).toHaveBeenCalledTimes(1)
    suffix = '.pt'
    expect(await comfyModelFiles('vae', true)).toEqual(['a.pt', 'sub/vae.pt'])
    expect(await comfyModelFiles('loras')).toEqual(['a.pt', 'sub/loras.pt'])
    expect(fetch).toHaveBeenCalledTimes(2)
    await expect(comfyModelFiles('constructor' as ComfyModelFolder)).rejects.toMatchObject({ code: 'MODEL_UNKNOWN' })
    expect(fetch).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})
