import type { ModDef } from '@vx/modkit/shared'

const mod: ModDef = {
  id: 'emoji-extended',
  name: 'Emoji Extended',
  author: 'naudh1r',
  version: '1.0.0', game: '>=0.9.2 <=0.9.4',
  scope: 'anytime',
  defaultOn: false,
  blurb:
    'Every emoji on the phone, not just eight. A smiley beside the box opens them all in tabs, with search, the ones you used last first and a skin tone for hands and people. Emoji in texts and posts stand a size up from the words, and a text of nothing but a few is drawn big. No AI calls.',
  offNote: 'The phone goes back to its row of eight. What you sent stays as you sent it.'
}
export default mod
