// Builds skills/authism, and the steps in AGENTS.md, from the docs, the tables, the tests and the code, so nothing is written twice.
// bun scripts/skill.ts            writes it
// bun scripts/skill.ts --check    fails when it is out of date, or when a link in the docs leads nowhere
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

const root = join(import.meta.dir, "..")
const skill = "skills/authism"
const REPO = "https://github.com/Blankeos/authism/"
/** Only for people reading the site. */
const NOT_FOR_AGENTS = ["index.mdx", "start.md", "add.md"]
/** What an agent copies or runs. Everything else stays in the repo. */
const ASSETS = ["data", "demo/site", "schema", "suite", "javascript", "rust", "go", "blood", "releases.json"]
const LEAVE_OUT = /(^|\/)(node_modules|bun\.lock|target|Cargo\.lock|\.DS_Store|suite\/README\.md|rust\/README\.md|go\/server|blood\/authism)(\/|$)|\.db|\/figtree-/
/** Wanted beside the code that reads it, in each language. The skill holds it only there, and links to the first. */
const DATA: Record<string, string[]> = {
  "data/common-passwords.txt": ["javascript/src/auth/common-passwords.txt", "rust/src/auth/common-passwords.txt", "go/auth/common-passwords.txt", "blood/native/common-passwords.txt"],
  "data/providers.json": ["javascript/src/auth/providers.json", "rust/src/auth/providers.json", "go/auth/providers.json", "blood/native/providers.json"],
}
/** Its table is made from the provider file. */
const PROVIDER_PAGE = "docs/provider-list.md"
/** Its list is made from releases.json. */
const CHANGES_PAGE = "docs/changes.md"

const read = (path: string) => readFileSync(join(root, path), "utf8")
const filesIn = (folder: string): string[] =>
  !existsSync(join(root, folder)) ? [] : statSync(join(root, folder)).isFile() ? [folder] : readdirSync(join(root, folder)).flatMap((name) => {
    const path = `${folder}/${name}`
    if (LEAVE_OUT.test(path)) return []
    return statSync(join(root, path)).isDirectory() ? filesIn(path) : [path]
  }).sort()

type Entry = {
  name: string; settings?: Record<string, { default?: string }>;
  about: { proves_email: string; why: string; setup?: string; docs: string[]; checked: string; tried: boolean | string }
}
/** The page with one row for each provider. */
function withTable() {
  const providers: Record<string, Entry> = JSON.parse(read("data/providers.json"))
  const rows = Object.entries(providers).filter(([id]) => id !== "oidc").map(([id, { name, settings = {}, about }]) => {
    const say = (what: string, parts: string[]) => parts.length && `${what} ${parts.map((part) => `\`${`${id}_${part}`.toUpperCase()}\``).join(", ")}.`
    const parts = Object.keys(settings)
    const optional = (part: string) => settings[part]!.default !== undefined
    const know = [about.why, say("Also needs", parts.filter((part) => !optional(part))), say("May have", parts.filter(optional)), about.setup]
    const code = (text: string) => text.replace(/(?<!`)\b([a-z]+(_[a-z]+)+|[A-Z]+(_[A-Z]+)+)\b/g, "`$1`")
    const docs = about.docs.find((url) => !url.includes("/.well-known/")) ?? about.docs[0]
    return `| [${name}](${docs}) | \`${id}\` | ${code(about.proves_email)} | ${code(know.filter(Boolean).join(" "))} | ${about.checked} | ${about.tried || "no"} |`
  })
  const table = ["| Provider | Id | Proves the email | Good to know | Checked | Tried |", "|---|---|---|---|---|---|", ...rows].join("\n")
  return read(PROVIDER_PAGE).replace(/(\[\/\/\]: # \(providers\)\n)[\s\S]*?(\[\/\/\]: # \(end\))/, (_, start: string, end: string) => `${start}\n${table}\n\n${end}`)
}

type Release = { version: string; date: string; security_fixes: number; changes: string[] }
function withReleases() {
  const list = (JSON.parse(read("releases.json")) as Release[]).map(({ version, date, security_fixes: fixes, changes }) =>
    `## ${version}\n\n${date}. ${fixes ? `**${fixes} security fix${fixes > 1 ? "es" : ""}.**` : "No security fixes."}\n\n${changes.map((one) => `- ${one}`).join("\n")}`)
  return read(CHANGES_PAGE).replace(/(\[\/\/\]: # \(releases\)\n)[\s\S]*?(\[\/\/\]: # \(end\))/, (_, start: string, end: string) => `${start}\n${list.join("\n\n")}\n\n${end}`)
}
const MADE: Record<string, () => string> = { [PROVIDER_PAGE]: withTable, [CHANGES_PAGE]: withReleases }

type Page = { source: string; route: string; name: string; title: string; description: string; body: string }
const pages: Page[] = filesIn("docs").filter((path) => /\.mdx?$/.test(path)).map((path) => {
  const source = relative("docs", path)
  const [, head = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(MADE[path]?.() ?? read(path)) ?? []
  const field = (key: string) => new RegExp(`^${key}: (.+)$`, "m").exec(head)?.[1] ?? ""
  const route = "/" + source.replace(/\.mdx?$/, "").replace(/(^|\/)index$/, "")
  return { source, route, name: route.split("/").at(-1)! + ".md", title: field("title"), description: field("description"), body: body.trim() }
})
const references = pages.filter((page) => !NOT_FOR_AGENTS.includes(page.source))
const problems: string[] = []

/** Site links and repo links, turned into files inside the skill. `up` leads from the file to the skill. */
function links(text: string, from: string, up: string) {
  return text.replace(/\]\(([^)\s]+)\)/g, (whole, target: string) => {
    const inRepo = /^(?:blob|tree)\/main\/(.+)$/.exec(target.startsWith(REPO) ? target.slice(REPO.length) : "")?.[1]
    if (inRepo) {
      if (!existsSync(join(root, inRepo))) problems.push(`${from} links to ${inRepo}, which is not in the repo`)
      if (LEAVE_OUT.test(inRepo) || !ASSETS.some((asset) => `${inRepo}/`.startsWith(`${asset}/`))) return whole
      return `](${up}assets/${DATA[inRepo]?.[0] ?? inRepo})`
    }
    if (!target.startsWith("/") || target === "/llms.txt") return whole
    const [path = "", anchor] = target.split("#")
    const page = pages.find((one) => one.route === path)
    if (!page) problems.push(`${from} links to ${path}, which is not a page`)
    if (path === "/add") return `](${up}SKILL.md${anchor ? `#${anchor}` : ""})` // its sections are in there
    if (page && !references.includes(page)) problems.push(`${from} links to ${path}, which the skill leaves out`)
    return `](${up}references/${page?.name}${anchor ? `#${anchor}` : ""})`
  })
}

/** Site links and repo links, turned into paths from the root of the repo. */
const pathLinks = (text: string) => text.replace(/\]\(([^)\s]+)\)/g, (whole, target: string) => {
  const inRepo = /^(?:blob|tree)\/main\/(.+)$/.exec(target.startsWith(REPO) ? target.slice(REPO.length) : "")?.[1]
  if (inRepo) return `](${inRepo})`
  const [path = "", anchor] = target.split("#")
  const page = pages.find((one) => one.route === path)
  return page ? `](docs/${page.source}${anchor ? `#${anchor}` : ""})` : whole
})

/** The part of a page under one heading. */
function section(route: string, heading: string) {
  const body = pages.find((page) => page.route === route)?.body ?? ""
  const found = `\n${body}`.split(new RegExp(`\n###? ${heading}\n`))[1]?.split(/\n###? /)[0]?.trim()
  if (!found) throw new Error(`${route} has no "${heading}"`)
  return found
}

const BLOCKS: Record<string, () => string> = {
  add: () => section("/add", "Steps"),
  confirm: () => section("/start", "Turn on email confirmation"),
  providers: () => section("/provider-list", "Turn one on"),
  which: () => section("/add", "Which providers"),
  codes: () => section("/add", "Codes, phone apps and organizations"),
  proxy: () => section("/add", "Behind a proxy"),
  rows: () => section("/add", "Rows from before"),
  port: () => section("/porting", "Steps"),
  references: () => references.map((page) => `- [${page.title}](${page.route}): ${page.description}`).join("\n"),
}

/** Comments that point at a page of the docs, pointed at the reference instead. */
const pointers = (text: string) => text
  .replace(/\bdocs\/(?:spec\/)?([a-z-]+\.md)\b/g, "references/$1")
  .replace(/\bdocs\/spec\b/g, "references/spec.md")

const out: Record<string, string> = {}
/** Tabs are for the site. An agent gets a heading for each, and all that is in them. */
const withoutTabs = (text: string) => text
  .replace(/^<div class="landing">(?:<span id="[^"]+" \/>)+<\/div>\n\n/gm, "")
  .replace(/^<Tabs .*>\n|^<\/Tab>\n|^<\/Tabs>\n\n/gm, "")
  .replace(/^<Tab value="([^"]+)">$/gm, "### $1")

for (const page of references) {
  const text = links(withoutTabs(page.body), `docs/${page.source}`, "../")
  out[`${skill}/references/${page.name}`] = `# ${page.title}\n\n${text}\n`
}
for (const [from, copies] of Object.entries(DATA)) for (const to of copies) out[to] = out[`${skill}/assets/${to}`] = read(from)
for (const [page, make] of Object.entries(MADE)) out[page] = make()
for (const path of ASSETS.flatMap(filesIn)) if (!(path in DATA) && !Object.values(DATA).flat().includes(path)) out[`${skill}/assets/${path}`] = pointers(read(path))
// SKILL.md and AGENTS.md are written by hand, apart from the blocks between their markers.
const withBlocks = (path: string, turn: (text: string) => string) => read(path).replace(
  /(<!-- from the docs: (\w+) -->\n)[\s\S]*?(<!-- end -->)/g,
  (_, start: string, name: string, end: string) => start + `${turn(BLOCKS[name]!())}\n${end}`,
)
out[`${skill}/SKILL.md`] = withBlocks(`${skill}/SKILL.md`, (text) => links(text, "SKILL.md", ""))
out["AGENTS.md"] = withBlocks("AGENTS.md", pathLinks)

if (new Set(references.map((page) => page.name)).size !== references.length) problems.push("two pages would become the same reference file")
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}

const old = [...filesIn(`${skill}/references`), ...filesIn(`${skill}/assets`)].filter((path) => !(path in out))
const changed = Object.keys(out).filter((path) => !existsSync(join(root, path)) || read(path) !== out[path])
if (process.argv.includes("--check")) {
  if (old.length + changed.length === 0) {
    console.log("The skill is up to date.")
    process.exit()
  }
  console.error(`Out of date. Run: bun scripts/skill.ts\n${[...changed, ...old].map((path) => `  ${path}`).join("\n")}`)
  process.exit(1)
}
for (const path of old) rmSync(join(root, path))
for (const path of changed) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), out[path]!)
}
console.log(`${Object.keys(out).length} files, ${changed.length} written, ${old.length} removed`)
