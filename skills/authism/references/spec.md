# The spec

Everything an implementation needs, in any language, with no need to read another implementation.

- **Must** is checked by the [tests](../references/testing.md) wherever a request can show it.
- **◦** marks what can't be seen from outside. Review it by hand.
- ***Why*** gives the reason for a choice that isn't obvious.

**Start with these two.** The rest says how each part must behave.

- **[Endpoints](../references/endpoints.md)**: every path, what it takes and what it answers
- **[Database Schema](../references/schema.md)**: the tables, ready to run on PostgreSQL and SQLite

| Page | What it settles |
|---|---|
| [Settings](../references/settings.md) | Environment variables, and when to refuse to start |
| [Secrets](../references/secrets.md) | How tokens are made, and what is stored of them |
| [Emails and passwords](../references/passwords.md) | What counts as valid, and how passwords are hashed |
| [Unconfirmed emails](../references/unconfirmed.md) | Letting people in before they prove their email |
| [Requests and answers](../references/requests.md) | Checks on every request, error codes, the shape of a user |
| [Sessions and cookies](../references/sessions.md) | Cookie names, how long a session lives, what *fresh* means |
| [Signing in with a provider](../references/providers.md) | Going there, coming back, linking |
| [The provider file](../references/provider-data.md) | What each provider needs, as data |
| [Signing in with a code](../references/codes.md) | Eight digits by mail, and what guards them |
| [Phone apps](../references/apps.md) | Signing in and linking from an app |
| [Organizations](../references/organizations.md) | Members, roles, invitations. Level 2, off by default |
| [Mail](../references/mail.md) | Which mails, to whom, holding what |
| [Limits](../references/limits.md) | What is counted, and how to find the caller's address |
| [Races](../references/races.md) | Two requests at the same moment |

Two more pages belong to it: [Your frontend](../references/frontend.md) and the [JWT add-on](../references/tokens.md).
