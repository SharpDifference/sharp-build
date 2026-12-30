/** Shared composition only. Identity and clothing stay in each person's own prompt. */
export const AFTERMATH_PRESETS = {
  cowgirl: ['cowgirl_position', 'straddling'],
  reverse_cowgirl: ['reverse_cowgirl_position', 'straddling'],
  missionary: ['missionary'],
  from_behind: ['doggystyle', 'from_behind'],
  spooning: ['spooning'],
  oral: ['oral'],
  manual: ['handjob']
} as const

export type AftermathPreset = keyof typeof AFTERMATH_PRESETS

export function readAftermathPreset(value: unknown): AftermathPreset | undefined {
  return typeof value === 'string' && Object.hasOwn(AFTERMATH_PRESETS, value)
    ? value as AftermathPreset : undefined
}
