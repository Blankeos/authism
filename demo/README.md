# The demo

```sh
bun demo/start.ts               # JavaScript answers
bun demo/start.ts rust          # or Rust, and so on
```

Open http://localhost:4420/sign-up. Ctrl+C stops it and deletes everything.

| | |
|---|---|
| `site` | The pages: plain HTML, CSS and JavaScript. No framework, no build. Any backend can serve them. |
| `start.ts` | Starts one backend with an empty database and stands in front of it |
| `live` | The panel beside the page, and the page of the pretend providers |

The cake shows how deep a request went. When something says no, it shows which layer did.

## Things to try

- Sign up, open the mail beside the page, and try `password123` before a good password.
- Sign in with a wrong password six times.
- Sign up as `alex@example.com`, then continue with GitHub as Alex: it opens the same account and a mail says so.
- Do it again with Google as "Someone else", `alex@example.com`, not verified: it stays shut.
- Continue with Roblox, which never tells an email.
- Press "Email me a code" on the sign-in page, and type a wrong one six times.
- Make an organization, invite `sam@example.com`, and join it from a private window.
- Show others: `DEMO_PROVIDERS=apple,microsoft,discord`, or `all`.
- Ask to reset an email that has no account: the page says the same, and no mail comes.
- Sign in from a private window too, then change your password in the first.
- Start it with `AUTH_CONFIRM_EMAIL=off` and sign up without a mail.
- Press "Skip 20 minutes", then delete the account.

## Why it can't end up in production

- The panel and the pretend services are never part of a backend. `start.ts` stands in front of an unchanged one and adds them to the page.
- It listens on this machine only, answers only to `localhost`, and doesn't run with `NODE_ENV=production`.
- Every backend refuses pretend providers when `AUTH_URL` is `https:`, and refuses `http:` for anything but this machine. The suite checks both.
- Secrets are cut to four characters before the panel gets them.

## Another language

Add one line to `LANGUAGES` in `start.ts`: its name and how to run it. It gets the settings in [the spec](../docs/spec/settings.md).
