---
title: Organizations
description: Roles, invitations, and why there is always an owner. Level 2, off unless you switch it on.
---

Set `AUTH_ORGANIZATIONS=on` and run [the second file](/spec/schema#level-2-organizations). While it is off, every endpoint here answers `404 method_off`, and nothing touches its tables. **Once people use it, leave it on:** an account deleted while it is off can leave an organization that nobody owns. Its members can still leave it.

## Which one

**The request names the organization, in its address, and membership is checked every time.** Nothing in the session says which one is open. *Why: two tabs can show two organizations, someone who is taken out is out at once, and level 1 stays as it is.* Your own endpoints do the same: put the id in the path, and call the same check. A role that doesn't exist, such as `Owner` for `owner`, is a mistake in your code: that check must stop with an error, at start or at the first request, and never let anyone in. ◦ Remember the last one someone opened wherever you like, but only as a wish.

An organization you are not in answers `404 not_found`, exactly like one that doesn't exist.

## Who may do what

| | member | admin | owner |
|---|---|---|---|
| See it and its members, leave | yes | yes | yes |
| Rename it, invite, see and take back invitations, change roles, take members out | | yes | yes |
| Do any of that to an owner, make someone an owner, delete the organization | | | yes |

Anything your role doesn't cover is `403 not_allowed`.

- **Nobody hands out a role above their own**, by changing one or by inviting, and nobody changes, takes out or replaces a member or an invitation with a role above theirs. Who sent the invitation doesn't matter.
- **What touches an owner takes a [fresh](/spec/sessions) sign-in**: making one, changing or taking out one, and deleting the organization. *Why: the others couldn't undo it.* An invitation counts when it is **sent** and makes an owner, also in place of another one. Accepting one and taking one back never need it. *Why: the owner who sent it signed in for it, and taking it back gives nobody anything.*
- **There is always an owner.** The last one can't leave, step down or delete their account: `409 last_owner`. They make someone else an owner first, or delete the organization.
- **Whoever is taken out, leaves or gets a lower role** loses the invitations they sent. *Why: they could have invited themselves.* Whoever is taken out or leaves also loses one that waits for the email they have. One for another address of theirs can't be recognised, so look at the list. Deleting an account ends no invitation to its address: it belongs to the organization, and opens only for whoever has that inbox.
- **Whatever ends all of someone's other sessions by itself** (a reset, a new password or email, an unlink) ends the invitations they sent too, in every organization. *Why: whoever was in the account could have invited themselves.*

## Invitations

`POST /auth/organizations/:id/invitations` stores a token's hash and mails a link, `AUTH_URL/invitation#token=…`, good for 7 days. It needs mail. Someone whose own address nobody proved can't invite (`403 confirm_email`, and the confirm mail). An account that has no email at all may: a provider knows who it is. *Why: accounts that nobody proved cost nothing to make, and could fill any inbox from your server.* An address has one invitation per organization: a new one replaces it, and the link before ends. Someone who is in already: `409 already_member`. The answer doesn't say whether the address has an account.

**The mail names neither the organization nor who invited.** *Why: anyone can make one, and call it what they like. Your server would be sending their words to strangers.* The page behind the link asks `POST /auth/invitation`, which shows the name.

`POST /auth/invitation/finish` takes someone in. They must be signed in, with exactly the address it was sent to (`403 other_email`) and that address proven (`403 confirm_email`, and the confirm mail; without mail the same answer, and nothing is sent or printed). Refusing uses nothing up. One `DELETE … RETURNING` decides who used it. Someone who is a member by then keeps their role.

## At the same moment

Every change here is one transaction that takes rows in this order: the row of the user who asks ([and checks their session](/spec/races)), the organization's row, and only then reads anyone's role. Each `UPDATE`s them, so that two changes wait for each other. Whether a change touches an owner, and so takes a fresh sign-in, is decided there too. After taking an owner out, look whether one is left, and undo it if not.

- **Making an organization** takes the user's row first too. *Why: the account could be deleted at that moment, and leave an organization that nobody owns.*
- **Deleting an account** takes its row, then each of its organizations in the order of their ids, and leaves them one by one. Ending the invitations someone sent goes in that order too.

If your own code deletes rows of `auth_user`, it must do the same.

## Not here

No organization in the session or in the [JWT](/tokens), no teams inside one, no roles of your own, no joining by domain, and no mail to someone who is taken out. Your own tables can add what your app needs.
