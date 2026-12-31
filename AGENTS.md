# For agents

**To add Authism to an app, or port it to a language**, follow [`skills/authism/SKILL.md`](skills/authism/SKILL.md). What follows is for changing Authism itself.

The rules are in [`docs`](docs): [the beliefs](docs/beliefs.md), then [the spec](docs/spec/index.md). When code and spec disagree, the spec is right.

- The spec first, then the test, then the code. All in one change.
- Every test guards something real. Don't add one that repeats another, and don't loosen one to make code pass.
- Never log or print a token, password, code, cookie or mail body, and never commit a real key.
- Don't call it "secure". Say which checks it passes.
- Keep it small. Someone will read all of it before trusting it.
- Never edit `skills/authism/references` or `skills/authism/assets`, or the text between the markers in `SKILL.md`. They are built from the docs and the code.

```sh
bun scripts/skill.ts            # rebuild the skill after any change
bun scripts/skill.ts --check    # is it up to date, and do the docs' links work?
npx gittydocs@latest dev docs   # the docs site

cd javascript && bun install
bun run check                   # types
bun run test                    # the suite, SQLite
AUTHISM_DATABASE=postgres://… bun run test
bun breaks.ts                   # does the suite notice flaws?
```
