---
title: Emails and passwords
description: What counts as an email, what makes a good password, and how it is hashed.
---

**An email** is trimmed, then ASCII letters are lowered. It must be printable ASCII without spaces, `"`, `<`, `>`, `,`, `;`, `:`, `\`, `(` or `)`, have exactly one `@`, something before it, and a domain that contains a dot and neither starts nor ends with one; at most 254 characters. Anything else is `400 invalid_email`. *Why ASCII only: Unicode case rules turn some look-alikes into ordinary letters, and a reset then goes to someone else.* Dots and `+tags` are kept: they are different addresses.

**A password** has 15 characters or more (Unicode code points) and at most 1024 bytes. Any character is fine, spaces included, and nothing is trimmed or cut. There are no rules about capitals or symbols, and it never expires. `400 weak_password` when it:

- is too short or too long,
- is on [the list](https://github.com/Blankeos/authism/blob/main/data/common-passwords.txt) (compared in lower case),
- is the account's email, or uses fewer than 5 different characters.

*Why 15: it is what NIST SP 800-63B-4 and OWASP ask for when a password is the only step.*

**Stored** with Argon2id, version 19, a random salt of 16 bytes, at least 19 MiB of memory, 2 passes and 1 lane, in the usual form: `$argon2id$v=19$m=19456,t=2,p=1$salt$hash`. A hash made with other settings still verifies; after a correct sign-in, store a new one made with yours. *Until then such an account answers faster or slower than an unknown one, which tells that it exists: know this if you bring users from elsewhere.* Hash at most a few at a time (one per processor is a good start) and let the rest wait: each takes 19 MiB. ◦

The server hashes exactly the bytes it gets. Pages normalise to Unicode NFC before sending.
