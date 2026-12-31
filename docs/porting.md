---
title: Port it to a new language
description: How to write Authism in another language from the spec and the tests.
---

You need three things: the [spec](/spec), the [tables](https://github.com/Blankeos/authism/tree/main/schema) and the [tests](/testing). You shouldn't need to read another version. If you do, the spec has a gap: fix the spec.

## Steps

1. **Read** [the beliefs](/beliefs) and every page of [the spec](/spec).
2. **Choose the parts.** No auth libraries. Fine to use: a web framework, a database driver, an Argon2 library, an SMTP client, the language's own crypto.
3. **Get the tests running early**, as soon as `/auth/methods` answers. Then go file by file: `requests`, `sign-up`, `sign-in`, `sessions`, `reset`, `account`, `providers`, `linking`, `limits`, `settings`, `token`, `unconfirmed`, `trouble`, `codes`, `apps`, and `organizations` once you have level 2.
4. **Run them on every database you support.** PostgreSQL finds races and deadlocks that SQLite can't.
5. **Check by hand** every line marked ◦.
6. **Add one line** to `LANGUAGES` in [`demo/start.ts`](https://github.com/Blankeos/authism/blob/main/demo/start.ts), and go through the demo with it.
7. **Break your code on purpose**, as [`breaks.ts`](https://github.com/Blankeos/authism/blob/main/javascript/breaks.ts) does, and see that the tests notice.

## Take these along

- [`data/common-passwords.txt`](https://github.com/Blankeos/authism/blob/main/data/common-passwords.txt), read at start
- [`data/providers.json`](https://github.com/Blankeos/authism/blob/main/data/providers.json), read at start or built in. Write code for [its fields](/spec/provider-data), never for one provider.
- [`schema`](https://github.com/Blankeos/authism/tree/main/schema), unchanged: the same names in every language
