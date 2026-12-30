import type { SocialPost } from '@vx/modkit/shared'

const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const counts = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven']
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december']

/** Both semester clocks start on Monday. Match the date shown on the post, including carried posts. */
export function feedDateFilter(query: string, today: number, label: (date: number) => string):
  ((post: SocialPost) => boolean) | undefined {
  const text = query.toLowerCase()
  const day = /\b(morning|afternoon|daytime)\b/.test(text) ? 0 : /\b(nights?|evening|tonight)\b/.test(text) ? 1 : undefined
  const on = (matches: (date: number) => boolean) =>
    (post: SocialPost): boolean => (day === undefined || day === post.time) && matches(post.date)
  const explicit = /\b([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(text)
  if (explicit) {
    const month = months.find(m => m === explicit[1] || m.slice(0, 3) === explicit[1])
    if (month) return on(date => label(date).toLowerCase() === month.slice(0, 3) + ' ' + Number(explicit[2]))
  }
  if (/\blast semester\b/.test(text)) return on(date => date < 0)
  const monday = today - today % 7
  if (/\blast week\b/.test(text)) return on(date => date >= monday - 7 && date < monday)
  if (/\blast weekend\b/.test(text)) return on(date => date >= monday - 2 && date < monday)
  const weekday = weekdays.findIndex(name => new RegExp('\\b(?:last|this past) ' + name + '\\b').test(text))
  if (weekday >= 0) return on(date => date === today - ((today - weekday + 7) % 7 || 7))
  if (/\b(yesterday|yday|last night|last evening)\b/.test(text)) return on(date => date === today - 1)
  if (/\b(today|tonight|this morning|this afternoon|this evening)\b/.test(text)) return on(date => date === today)
  const ago = /\b(a|one|two|three|four|five|six|seven|\d+) (?:days?|nights?) ago\b/.exec(text)
  if (!ago) return undefined
  const back = ago[1] === 'a' ? 1 : /^\d+$/.test(ago[1]) ? Number(ago[1]) : counts.indexOf(ago[1])
  return on(date => date === today - back)
}

/** Calendar words in a dated request don't describe the subject of a post. */
export function feedDateWord(word: string): boolean {
  return weekdays.includes(word) || counts.includes(word) ||
    months.some(month => month === word || month.slice(0, 3) === word) ||
    /^(?:past|weekend|tonight|nights|yday|daytime|\d+(?:st|nd|rd|th)?)$/.test(word)
}
