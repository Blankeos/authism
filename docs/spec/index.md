---
title: The spec
description: How to read the spec, and which page holds what.
---

Everything an implementation needs, in any language, with no need to read another implementation.

- **Must** is checked by the [tests](/testing) wherever a request can show it.
- **◦** marks what can't be seen from outside. Review it by hand.
- ***Why*** gives the reason for a choice that isn't obvious.

| Page | What it settles |
|---|---|
| [Settings](/spec/settings) | Environment variables, and when to refuse to start |
| [Tables and secrets](/spec/tables) | The six tables, how tokens are made and stored |
| [Emails and passwords](/spec/passwords) | What counts as valid, and how passwords are hashed |
| [Unconfirmed emails](/spec/unconfirmed) | Letting people in before they prove their email |
| [Requests and answers](/spec/requests) | Checks on every request, error codes, the shape of a user |
| [Sessions and cookies](/spec/sessions) | Cookie names, how long a session lives, what *fresh* means |
| [Endpoints](/spec/endpoints) | Every path under `/auth`, step by step |
| [Signing in with a provider](/spec/providers) | Going there, coming back, linking |
| [The provider file](/spec/provider-data) | What each provider needs, as data |
| [Mail](/spec/mail) | Which mails, to whom, holding what |
| [Limits](/spec/limits) | What is counted, and how to find the caller's address |
| [Races](/spec/races) | Two requests at the same moment |

Two more pages belong to it: [Your frontend](/frontend) and the [JWT add-on](/tokens).
