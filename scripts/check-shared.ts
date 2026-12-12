// Checks that the files shared by the site and the API have not drifted apart.
// This script is itself shared: keep it byte-identical in both repos.
//
//   npm run check-shared            compare with ../<other repo> on disk, or with
//                                   GitHub if there is no such folder
//   npm run check-shared -- --remote  always compare with GitHub
//
// On GitHub the other repo is read from the branch with this PR's name if there
// is one, else from main: a change made in both repos passes once both PRs use
// the same branch name. On a push to main a mismatch is only a warning, so the
// API (deployed first) is not blocked while the site's PR is still open.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

type Repo = 'web' | 'api'
const NAME: Record<Repo, string> = { web: 'remember-me-web', api: 'remember-me-api' }
const OWNER = 'RamirKolesnik'

/** Read a file of one repo: its text with LF line endings, or null if it is missing. */
type Reader = (path: string) => Promise<string | null>

interface Check {
  name: string
  web: string
  api: string
  /** Pull the compared value out of a file; the whole text when absent. */
  pick?: { web: (s: string) => string; api: (s: string) => string }
}

/** `'id': … '#RRGGBB'` pairs inside a text, sorted by id, as "id=#RRGGBB" lines. */
function colours(text: string, pattern: RegExp): string {
  const pairs = [...text.matchAll(pattern)].map((m) => `${m[1]}=${m[2]!.toUpperCase()}`)
  if (!pairs.length) throw new Error('no colours found: has the code moved?')
  return pairs.sort().join('\n')
}

/** A top-level object literal, from its name to the closing brace at the start of a line. */
function block(text: string, name: string): string {
  const m = text.match(new RegExp(`${name}\\b[^=]*=\\s*\\{([\\s\\S]*?)\\n\\}`))
  if (!m) throw new Error(`${name} not found: has the code moved?`)
  return m[1]!
}

function ownerHeader(text: string): string {
  const m = text.match(/OWNER_HEADER\s*=\s*'([^']+)'/)
  if (!m) throw new Error('OWNER_HEADER not found: has the code moved?')
  return m[1]!
}

const CHECKS: Check[] = [
  { name: 'wall.ts', web: 'app/shared/wall.ts', api: 'src/domain/wall.ts' },
  { name: 'profile.ts', web: 'app/shared/profile.ts', api: 'src/domain/profile.ts' },
  { name: 'community.ts', web: 'app/shared/community.ts', api: 'src/domain/community.ts' },
  { name: 'api.ts', web: 'app/shared/api.ts', api: 'src/domain/api.ts' },
  { name: 'check-shared.ts', web: 'scripts/check-shared.ts', api: 'scripts/check-shared.ts' },
  {
    name: 'tag colours',
    web: 'app/shared/tags.ts',
    api: 'src/domain/story.ts',
    pick: {
      web: (s) => colours(block(s, 'TAG_STYLE'), /'([a-z-]+)':\s*\{\s*color:\s*'(#[0-9A-Fa-f]{6})'/g),
      api: (s) => colours(block(s, 'TAG_COLOR'), /'([a-z-]+)':\s*'(#[0-9A-Fa-f]{6})'/g),
    },
  },
  {
    name: 'owner key header',
    web: 'app/shared/owner.ts',
    api: 'src/http/owner.ts',
    pick: { web: ownerHeader, api: ownerHeader },
  },
  // Zone colours (tiers.ts / ZONE_COLOR in story.ts) are knowingly out of step:
  // add them here once the API's story card gets the new colours.
]

const lf = (s: string): string => s.replace(/\r\n/g, '\n')

function localReader(root: string): Reader {
  return async (path) => {
    const file = join(root, path)
    return existsSync(file) ? lf(readFileSync(file, 'utf8')) : null
  }
}

function githubReader(repo: Repo, ref: string): Reader {
  return async (path) => {
    const url = `https://raw.githubusercontent.com/${OWNER}/${NAME[repo]}/${encodeURIComponent(ref)}/${path}`
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    return lf(await res.text())
  }
}

async function branchExists(repo: Repo, ref: string): Promise<boolean> {
  // Every branch of both repos has a package.json.
  return (await githubReader(repo, ref)('package.json')) !== null
}

/** Where two texts first differ, for the report. */
function firstDiff(a: string, b: string): string {
  const la = a.split('\n'), lb = b.split('\n')
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) return `line ${i + 1}:\n      here:  ${la[i] ?? '(end of file)'}\n      there: ${lb[i] ?? '(end of file)'}`
  }
  return 'same lines, different bytes'
}

/** Compare every check; returns the problems found, empty when all match. */
async function compare(here: Repo, mine: Reader, theirs: Reader): Promise<string[]> {
  const other: Repo = here === 'web' ? 'api' : 'web'
  const problems: string[] = []
  for (const c of CHECKS) {
    const [a, b] = await Promise.all([mine(c[here]), theirs(c[other])])
    if (a === null || b === null) {
      problems.push(`${c.name}: ${a === null ? c[here] : `${NAME[other]}/${c[other]}`} is missing`)
      continue
    }
    try {
      const va = c.pick ? c.pick[here](a) : a
      const vb = c.pick ? c.pick[other](b) : b
      if (va !== vb) problems.push(`${c.name} (${c[here]} vs ${NAME[other]}/${c[other]}) differs at ${firstDiff(va, vb)}`)
    } catch (e) {
      problems.push(`${c.name}: ${(e as Error).message}`)
    }
  }
  return problems
}

async function main(): Promise<void> {
  const root = process.cwd()
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string }
  const here = (Object.keys(NAME) as Repo[]).find((r) => NAME[r] === pkg.name)
  if (!here) throw new Error(`run this from the root of ${NAME.web} or ${NAME.api}`)
  const other: Repo = here === 'web' ? 'api' : 'web'
  const mine = localReader(root)

  const sibling = resolve(root, '..', NAME[other])
  const remote = process.argv.includes('--remote') || !!process.env.CI || !existsSync(sibling)

  if (!remote) {
    const problems = await compare(here, mine, localReader(sibling))
    report(problems, `../${NAME[other]} (on disk)`, false)
    return
  }

  // A PR's branch name; on a push, the pushed branch.
  const branch = process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || ''
  const refs = branch && branch !== 'main' && await branchExists(other, branch) ? [branch, 'main'] : ['main']
  let problems: string[] = []
  for (const ref of refs) {
    problems = await compare(here, mine, githubReader(other, ref))
    if (!problems.length) return report(problems, `${NAME[other]}@${ref}`, false)
    if (ref !== 'main') console.log(`Not in step with ${NAME[other]}@${ref}, trying main.`)
  }
  const onMain = process.env.GITHUB_EVENT_NAME === 'push' && branch === 'main'
  report(problems, `${NAME[other]}@main`, onMain)
}

function report(problems: string[], against: string, warnOnly: boolean): void {
  if (!problems.length) {
    console.log(`Shared files match ${against}: ${CHECKS.map((c) => c.name).join(', ')}.`)
    return
  }
  const prefix = warnOnly ? '::warning::' : process.env.GITHUB_ACTIONS ? '::error::' : ''
  console.error(`Shared files differ from ${against}:`)
  for (const p of problems) console.error(`${prefix}${p}`)
  if (warnOnly) console.error('Push to main: a warning only. Bring the other repo in step.')
  else process.exitCode = 1
}

main().catch((e: unknown) => {
  console.error(`check-shared: ${(e as Error).message}`)
  process.exitCode = 1
})
