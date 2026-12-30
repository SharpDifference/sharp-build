import { packMod } from '../minigameKit'
import DARTS from '../minigameEntries/darts'

export default {
  ...packMod({
    id: 'naudh1r-darts',
    name: '[Nd] Arcade & Bar Games',
    author: 'naudh1r',
    version: '0.2.1',
    blurb: 'Darts with your friends: team up against the house or play a 301 rival match.',
    games: [DARTS]
  }),
  game: '>=0.9.2 <=0.9.4'
}
