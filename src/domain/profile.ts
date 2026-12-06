// Public profiles: rules shared by the API and the site (same file in both repos).

/** A handle is 3–24 lowercase letters, digits or underscores; shown as @handle. */
export const HANDLE_MIN = 3
export const HANDLE_MAX = 24
export const PROFILE_NAME_MAX = 40
export const BIO_MAX = 160

const HANDLE_RE = /^[a-z0-9_]{3,24}$/

/** Handles that would read as the site itself, or clash with its pages. */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  'admin', 'administrator', 'api', 'support', 'help', 'staff', 'moderator', 'mod', 'official',
  'team', 'root', 'system', 'null', 'undefined', 'me', 'my', 'you', 'p', 'f', 'gift', 'gifts',
  'heart', 'wall', 'livingwall', 'thelivingwall', 'rememberme', 'remember_me', 'immortalize',
  'founder', 'founders', 'settings', 'profile', 'profiles', 'login', 'signup', 'anthropic', 'claude',
])

/**
 * The handle as typed ("@Aziza ", "aziza"): trimmed, without a leading @,
 * lowercased. Whether it is acceptable is handleError's job.
 */
export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase()
}

export type HandleError = 'handle_too_short' | 'handle_too_long' | 'handle_chars' | 'handle_reserved'

/** Why a (normalized) handle can't be used, or null when it can. */
export function handleError(handle: string): HandleError | null {
  if (handle.length < HANDLE_MIN) return 'handle_too_short'
  if (handle.length > HANDLE_MAX) return 'handle_too_long'
  if (!HANDLE_RE.test(handle)) return 'handle_chars'
  if (RESERVED_HANDLES.has(handle)) return 'handle_reserved'
  return null
}
