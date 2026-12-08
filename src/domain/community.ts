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
