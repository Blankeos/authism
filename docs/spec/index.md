---
title: The spec
description: How to read the spec, and which page holds what.
---

Everything an implementation needs, in any language, with no need to read another implementation.

- **Must** is checked by the [tests](/testing) wherever a request can show it.
- **◦** marks what can't be seen from outside. Review it by hand.
- ***Why*** gives the reason for a choice that isn't obvious.

**Start with these two.** The rest says how each part must behave.

- **[Endpoints](/spec/endpoints)**: every path, what it takes and what it answers
- **[Database Schema](/spec/schema)**: the tables, ready to run on PostgreSQL and SQLite

| Page | What it settles |
|---|---|
| [Settings](/spec/settings) | Environment variables, and when to refuse to start |
| [Secrets](/spec/secrets) | How tokens are made, and what is stored of them |
| [Emails and passwords](/spec/passwords) | What counts as valid, and how passwords are hashed |
| [Unconfirmed emails](/spec/unconfirmed) | Letting people in before they prove their email |
| [Requests and answers](/spec/requests) | Checks on every request, error codes, the shape of a user |
| [Sessions and cookies](/spec/sessions) | Cookie names, how long a session lives, what *fresh* means |
| [Signing in with a provider](/spec/providers) | Going there, coming back, linking |
| [The provider file](/spec/provider-data) | What each provider needs, as data |
| [Signing in with a code](/spec/codes) | Eight digits by mail, and what guards them |
| [Phone apps](/spec/apps) | Signing in and linking from an app |
| [Organizations](/spec/organizations) | Members, roles, invitations. Level 2, off by default |
| [Mail](/spec/mail) | Which mails, to whom, holding what |
| [Limits](/spec/limits) | What is counted, and how to find the caller's address |
| [Races](/spec/races) | Two requests at the same moment |

Two more pages belong to it: [Your frontend](/frontend) and the [JWT add-on](/tokens).
