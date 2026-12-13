// Communities: rules shared by the API and the site (same file in both repos).
//
// A community is a patch of frames grown round one frame, its head: people
// who bought through "Claim a spot nearby" on the head or on a member, or
// through "Join this community", and whose cell touches the patch by a side
// or a corner. Gifts never join. Once the patch has more than 8 members (the
// ninth is past the 3x3 square round the head), the head's owner may name it.
// Who joins is settled by the API when the spot is held (migration 014).
import { containsLink } from './wall.ts'

/** A group may be named once it has more members than this, its head not counted. */
export const COMMUNITY_THRESHOLD = 8
export const COMMUNITY_NAME_MAX = 40
export const COMMUNITY_ABOUT_MAX = 280

/** Where a buyer came from, sent with the hold, with the frame that brought them. */
export type SourceKind = 'nearby' | 'community'
export const SOURCE_KINDS: readonly SourceKind[] = ['nearby', 'community']

/** Can a group with this many members (its head not counted) be named? */
export const canFound = (members: number): boolean => members > COMMUNITY_THRESHOLD

/** Members still needed before a group can be named. */
export const membersToGo = (members: number): number => Math.max(0, COMMUNITY_THRESHOLD + 1 - members)

/** A name as typed: trimmed, runs of white space made one space. */
export const tidyName = (raw: string): string => raw.trim().replace(/\s+/g, ' ')

export type CommunityTextError = 'name_required' | 'name_too_long' | 'about_too_long' | 'links_not_allowed'

/** Why a (tidied) name and description can't be used, or null when they can. */
export function communityTextError(name: string, about: string): CommunityTextError | null {
  if (!name) return 'name_required'
  if (name.length > COMMUNITY_NAME_MAX) return 'name_too_long'
  if (about.length > COMMUNITY_ABOUT_MAX) return 'about_too_long'
  if (containsLink(name) || containsLink(about)) return 'links_not_allowed'
  return null
}

/** Does the cell (x, y) touch, by a side or a corner, a cell that `has` accepts (other than itself)? */
export function touches(x: number, y: number, has: (x: number, y: number) => boolean): boolean {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if ((dx || dy) && has(x + dx, y + dy)) return true
    }
  }
  return false
}

/** A name or a search folded for matching: no accents, any case, one space. */
const foldName = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ')

/**
 * The communities' search (the panel's field, GET /communities?q): those
 * whose name has the text in it, accents and case aside. The whole name
 * first, then its start, then a word's start, then anywhere; each by place.
 */
export function searchCommunities<C extends { name: string; place: number }>(list: readonly C[], query: string, limit = 5): C[] {
  const q = foldName(query)
  if (!q) return []
  const scored: [C, number][] = []
  for (const c of list) {
    const name = foldName(c.name)
    let score = -1
    if (name === q) score = 0
    else if (name.startsWith(q)) score = 1
    else if (name.split(/[\s,()&'.-]+/).some((w) => w.startsWith(q))) score = 2
    else if (name.includes(q)) score = 3
    if (score >= 0) scored.push([c, score])
  }
  return scored.sort((a, b) => a[1] - b[1] || a[0].place - b[0].place).slice(0, limit).map(([c]) => c)
}
