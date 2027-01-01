---
title: What changed
description: Every version of the recipe, newest first, and what to do when your app was made from an older one.
---

Your app holds its own copy of the code, so nothing changes by itself. The [test](/testing) tells you when a newer recipe is out, and how many security fixes it has. To bring them in, say to your agent:

```text
Bring this app's Authism up to date, using https://github.com/Blankeos/authism
```

The version your app was made from is in its `authism.json`.

[//]: # (releases)

## 0.1.0

2027-01-01. **5 security fixes.**

- The first version with a number. An app without `authism.json` was copied earlier on the same day, and lacks these five security fixes. Bring it up to date.
- Security, linking: when only a provider confirmed the email, a first password or another email needs a mailed link.
- Security, linking: people from GitLab, Microsoft, Cognito and your own OpenID Connect server are known by their server or tenant too, not by the id alone.
- Security, recovery: others can't use up the reset mails of an account.
- Security, sessions: unlinking a provider gives the browser a new session, as a new password does.
- Security, sessions: a change to an account checks once more, when its turn comes, that the session is still good.
- New tables, paths and callback addresses. [How to move an app that has people in it](/spec/schema#coming-from-auth_identity): passwords stay, and everyone signs in once more.
- New: codes by mail, phone apps, and organizations.

[//]: # (end)

The same list, for programs: [`releases.json`](https://github.com/Blankeos/authism/blob/main/releases.json).
