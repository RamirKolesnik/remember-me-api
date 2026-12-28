// The API's answers and error codes: the contract between the API and the site
// (same file in both repos). The API builds its answers to these types, the site
// reads them through its useApi wrappers; a drift fails typecheck on one side.
// Times are ISO strings, money is in cents.
import type { SourceKind, CommunityTextError } from './community.ts'
import type { HandleError } from './profile.ts'
import type { Milestones, PlacementError, Sold, Wave, ZoneCounts, ZoneId } from './wall.ts'

// ---- Errors -----------------------------------------------------------------

/**
 * Every `error` the API answers with, besides Fastify's own schema refusals
 * (400, `error: 'Bad Request'` and a `message`).
 */
export type ApiErrorCode =
  | PlacementError | HandleError | CommunityTextError | PhotoError
  | 'bad_window' | 'window_too_large'
  | 'not_found' | 'busy'
  | 'owner_key_required' | 'captcha_failed' | 'unknown_photo' | 'rejected_by_moderation'
  | 'zone_closed' | 'spot_taken' | 'hold_exists' | 'payments_unavailable'
  | 'gift_not_found' | 'gift_unwrapped'
  | 'profile_not_found' | 'no_profile' | 'handle_taken' | 'no_frames'
  | 'community_not_found' | 'not_your_frame' | 'in_a_community' | 'too_few_members'
  | 'community_name_taken' | 'community_exists'

/** Why an uploaded photo was refused before moderation. */
export type PhotoError = 'bad_data_url' | 'unsupported_type' | 'too_large' | 'not_an_image'

/**
 * An error answer. Some carry more: `zone_closed` the zone's `wave`,
 * `hold_exists` the buyer's `holdId` and `checkoutUrl`, `too_few_members`
 * the `members` so far, `rejected_by_moderation` a `reason`.
 */
export interface ApiErrorBody {
  error: ApiErrorCode
  wave?: number
  holdId?: number | null
  checkoutUrl?: string | null
  members?: number
  reason?: string
}

// ---- Frames -----------------------------------------------------------------

/** 'wrapped': a paid gift nobody has opened yet (no name or photo); 'unwrapped': an opened one. */
export type GiftState = 'wrapped' | 'unwrapped' | null

/** A frame as every list and card sends it. */
export interface ApiFrame {
  id: number
  /** Order in which the frame went live; null on a hold. */
  number: number | null
  x: number
  y: number
  size: number
  zone: number
  name: string
  note: string
  photoUrl: string | null
  /** ISO country code of the buyer, null when unknown. */
  country: string | null
  /** When it was paid; null on a hold. */
  placedAt: string | null
  gift: GiftState
  /** The named community the frame belongs to (as a member or its head), if any. */
  community: number | null
}

/** One frame on its own (GET /frames/:id, /frames/by-number/:n, POST /gifts/:token/unwrap). */
export interface ApiFrameCard extends ApiFrame {
  /** Its 9:16 story picture. */
  storyUrl: string
}

/** GET /wall/frames?x0&y0&x1&y1 (the site now loads the wall from /wall/cells), GET /wall/recent */
export interface FramesAnswer { frames: ApiFrame[] }

/**
 * GET /wall/cells: every live frame, light, to draw the wall from. One array
 * per field; the i-th entry of each belongs to the i-th frame. No notes: the
 * card asks for them (GET /frames/:id).
 */
export interface CellsAnswer {
  /** A photo's link is `photoBase + photo[i]`. */
  photoBase: string
  id: number[]
  /** 0 when the frame has none (never on a live frame). */
  number: number[]
  x: number[]
  y: number[]
  size: number[]
  /** '' on a wrapped gift. */
  name: string[]
  /** Photo key, '' for none. */
  photo: string[]
  /** ISO country code, '' when unknown. */
  country: string[]
  /** 0: not a gift, 1: wrapped, 2: unwrapped. */
  gift: (0 | 1 | 2)[]
  /** Community id, 0 for none. */
  community: number[]
  /**
   * The named communities: `head` the id of the head's frame, `photo` the key
   * of the community's own picture ('': the head's photo stands for it).
   */
  communities: { id: number; head: number; photo: string }[]
  /** When it was paid: `paidBase + paid[i]` seconds since the epoch; paid[i] is -1 when unknown. */
  paidBase: number
  paid: number[]
}

/** GET /wall/stats */
export interface StatsAnswer { frames: number; cellsTaken: number; cellsLeft: number }

/** GET /wall/holds: cells on hold by buyers right now. */
export interface HoldsAnswer { holds: { x: number; y: number; size: number }[] }

/** GET /wall/unwrapped?since: gifts opened since `since`; `now` is the next `since`. */
export interface UnwrappedAnswer { now: number; frames: ApiFrame[] }

// ---- Prices -----------------------------------------------------------------

/** A zone's price now (see zonePrice in wall.ts). */
export interface ZonePriceView {
  id: ZoneId
  open: boolean
  sold: number
  capacity: number
  step: number
  priceCents: number
  nextPriceCents: number | null
  leftAtPrice: number
}

/** GET /wall/pricing: where prices and waves stand. */
export interface PricingAnswer {
  sold: Sold
  zones: ZonePriceView[]
  waves: Wave[]
  foundersLeft: number
  /** For the tags (tagsOf in wall.ts). */
  milestones: Milestones
}

/** GET /price?x&y: the price of one cell, or why it is not for sale (still 200). */
export type PriceAnswer =
  | { priceCents: number; priceUsd: number; zone: ZoneId; nextPriceCents: number | null; leftAtPrice: number }
  | { error: PlacementError }
  | { error: 'zone_closed'; wave: number }

// ---- Countries and communities ----------------------------------------------

/** GET /wall/countries: live frames per country, most first. */
export interface CountryStats {
  total: number
  unknown: number
  countries: { code: string; count: number }[]
}

/** A row of the communities' top: most members first. */
export interface CommunityTopRow {
  id: number
  name: string
  /** The head counted. */
  members: number
  place: number
  /** Its picture: its own, else the head's photo. */
  photoUrl: string | null
  head: { id: number; number: number | null; name: string; photoUrl: string | null }
}

/** GET /communities?limit&q (q: only those whose name has it in it) */
export interface CommunityTop { total: number; communities: CommunityTopRow[] }

/** GET /communities/:id: a community's plate. */
export interface CommunityAnswer {
  id: number
  name: string
  description: string
  createdAt: string
  /** Its picture: its own (ownPhoto), else the head's photo. */
  photoUrl: string | null
  ownPhoto: boolean
  /** The head counted. */
  members: number
  /** Its place in the top, of how many. */
  place: number
  of: number
  head: ApiFrame
  /** The public profile of the head's owner; null when the head frame has no owner key. */
  headHandle: string | null
}

// ---- Ranks ------------------------------------------------------------------

/** A buyer in the ranking: their public profile and what they bought for themselves. */
export interface BuyerRow {
  /** 1 for the most points; no two buyers share a place (see byPoints in wall.ts). */
  place: number
  handle: string
  name: string
  photoUrl: string | null
  /** pointsOf(zones). */
  points: number
  /** Frames bought for themselves, by zone. */
  zones: ZoneCounts
}

/** GET /ranks/buyers?limit: most points first. */
export interface BuyersTop { total: number; buyers: BuyerRow[] }

/** GET /me/rank: the owner's own place, of how many buyers; null until they buy a frame for themselves. */
export interface MyRankAnswer { rank: BuyerRow | null; of: number }

// ---- The live poll ----------------------------------------------------------

/** GET /wall/live?since&recent&top&slow: everything an open wall polls. */
export interface LiveAnswer {
  /** The server's clock: the next `since`. */
  now: number
  pricing: PricingAnswer
  /** The newest frames, newest first. */
  recent: ApiFrame[]
  /** Gifts unwrapped since `since`. */
  unwrapped: ApiFrame[]
  /** Only with slow=1. */
  countries?: CountryStats
  communities?: CommunityTop
}

// ---- Buying -----------------------------------------------------------------

/** POST /photos */
export interface PhotoAnswer { photoKey: string; url: string }

/** POST /reservations */
export interface ReserveRequest {
  x: number
  y: number
  size?: number
  /** Not for a gift: the recipient names it when they unwrap it. */
  name?: string
  note?: string
  photoKey?: string
  captchaToken?: string
  gift?: boolean
  /** Where the buyer came from: "Claim a spot nearby" or "Join this community" on that frame. */
  source?: SourceKind
  sourceFrameId?: number
}

/** POST /reservations: the hold and where to pay for it. */
export interface ReserveAnswer {
  id: number
  priceCents: number
  priceUsd: number
  zone: ZoneId
  expiresAt: string
  checkoutUrl: string
  /** The gift link's token (/gift/<token>), working once paid; null for a frame. */
  giftToken: string | null
}

/** POST /gifts/:token/unwrap */
export interface UnwrapRequest { name: string; note?: string; photoKey?: string; captchaToken?: string }

// ---- The owner's own things -------------------------------------------------

/** One of the owner's frames. members: people settled round it (it not counted); inGroup: it is in someone else's group. */
export interface MyFrame extends ApiFrame { members: number; inGroup: boolean }

/** A gift the owner gave that is still wrapped, with its link's token. */
export interface MyGift extends ApiFrame { giftToken: string | null }

/** A community headed by one of the owner's frames. photoUrl, members: as in CommunityAnswer. */
export interface MyCommunity {
  id: number
  headFrameId: number
  name: string
  description: string
  photoUrl: string | null
  ownPhoto: boolean
  members: number
}

/**
 * A group round somebody else's frame that the owner's frames settled in. Its
 * head may not have named it yet: then it has no id and no name.
 */
export interface MyGroup {
  id: number | null
  name: string | null
  description: string
  photoUrl: string | null
  /** The head counted. */
  members: number
  head: ApiFrame
  headHandle: string | null
  /** The owner's frames in it, oldest first. */
  frameIds: number[]
}

/** A gift the owner gave that someone opened: only its zone and when, never the frame it became. */
export interface MyOpenedGift { zone: ZoneId; openedAt: string }

/** GET /me/frames */
export interface MyFramesAnswer {
  frames: MyFrame[]
  gifts: MyGift[]
  opened: MyOpenedGift[]
  communities: MyCommunity[]
  groups: MyGroup[]
}

/** GET /me/country: worked out from the request, nothing stored. */
export interface CountryAnswer { country: string | null }

/**
 * PUT /me/communities. The picture: photoKey (an uploaded photo, POST
 * /photos), null for the head's photo, or left out to keep it as it is.
 */
export interface CommunityRequest { frameId: number; name: string; description?: string; photoKey?: string | null }

/** PUT /me/communities: the plate, and every live frame in the community, its head first. */
export interface NamedCommunity extends CommunityAnswer { frameIds: number[] }

// ---- Profiles ---------------------------------------------------------------

/**
 * GET /profiles/:handle: a public profile. Every owner key has one from its
 * first frame on, with all its frames; the gifts it gave are never on it.
 */
export interface ApiProfile {
  handle: string
  name: string
  bio: string
  photoUrl: string | null
  createdAt: string
  /** Oldest first. beatAt: when the frame became the owner's (paid, or unwrapped for a gift). */
  frames: (ApiFrame & { beatAt: string | null })[]
}

/**
 * GET and PUT /me/profile: the owner's profile with what the form needs. Null
 * until the key's first frame goes live. ownPhoto: the picture is a photo the
 * owner uploaded; else it is photoFrameId's (null: the first frame's).
 */
export type MyProfileAnswer =
  | { profile: null }
  | { profile: ApiProfile; photoFrameId: number | null; ownPhoto: boolean }

/**
 * PUT /me/profile. The picture: photoKey (an uploaded photo, POST /photos),
 * photoFrameId (one of the key's frames; null: the first frame's), or neither
 * to keep it as it is.
 */
export interface ProfileRequest { handle: string; name: string; bio?: string; photoFrameId?: number | null; photoKey?: string | null }

/** GET /frames/:id/profile: what a frame's card links to. */
export interface FrameProfile { handle: string; name: string; frames: number }

/** GET /handles/:handle: is this handle free (your own counts as free)? */
export interface HandleAnswer { handle: string; available: boolean; error?: HandleError | 'handle_taken' }
