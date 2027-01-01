# Phone apps

The same endpoints, users and sessions as for the web. A phone app differs in two ways: it keeps its session token itself, and for a provider it has to send the person through the phone's browser and get them back. This follows [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) and [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636).

**Not supported:** web views inside an app, since the app could read what is typed there and Google refuses them; and the native Google and Apple sign-in sheets, for now.

## An app's request

**A request is an app's when it has `Authorization: Bearer <token>`, or `Auth-Client: app` while the app has no token yet.** This goes for every path under `/auth`, and for your own endpoints:

- **It must have no `Origin` and no `Sec-Fetch-Site`**, whatever they say and also for `GET`. Otherwise `403 cross_site`. *Why: a browser adds `Origin` to every `POST` and `DELETE` by itself, and a script can't take it away. So a page, even one of yours with a stranger's script in it, can't get a token by passing for an app. A `GET` in an old browser has neither, so* **no `GET` ever answers with a session's token.**
- **Its cookies are never read, and it is never sent one.** With a token and a cookie, only the token counts. A token that is wrong, old or missing means signed out, never the cookie. *Why: phones keep cookies without being asked, and one of the two would win by accident.*
- **Every answer that makes a session, or gives one a new token, has `"token"` beside the rest:** signing up and in, `POST /auth/password`, a finished change of email, and an unlink. A finished reset signs nobody in, so it has none. The app stores it in place of the old one. An answer to a page never has it. (`POST /auth/token` of the [JWT add-on](../references/tokens.md) answers everyone with a `token` of another kind: don't store that one.)

Another kind of `Authorization`, such as `Basic` in front of a site that isn't open yet, says nothing about apps.

The token is the one a cookie would hold: 43 characters, one row in `auth_session`, the same ends, and in the same list. Keep it in the phone's secure storage, the Keychain or the Keystore, never in preferences or a file.

**What a cookie does elsewhere**, for a [mailed code](../references/codes.md): `POST /auth/sign-in/code` answers an app `{"ok": true, "request": "…"}`, and `finish` takes `{"code", "request"}`. Without `request` it is `400 invalid_request`: a field is missing.

## Signing in with a provider

1. The app makes a `code_verifier` for this one visit: 32 random bytes in base64url. It opens this in the phone's browser (`ASWebAuthenticationSession`, a Custom Tab or an Auth Tab):
   `GET /auth/sign-in/:provider?redirect_url=<the app's address>&code_challenge=<base64url of SHA-256 of the verifier>`
2. The person goes to the provider and comes back to the [usual callback](../references/providers.md). So nothing new to register at any provider.
3. The callback answers `302` to `redirect_url` with `?code=…`, good for one minute. **It makes no session and touches none**: the browser stays signed in, or out, as it was.
4. The app sends `POST /auth/sign-in/token` with `{"code", "code_verifier"}`, and gets `{"user", "session", "token"}`.

**`redirect_url` is one of `AUTH_APP_URLS`, letter by letter**, or [a path for a page](../references/providers.md). Anything else is `400 invalid_request`, or your own `/sign-in` when [another site](../references/providers.md) sent it, and never a redirect to that address. With an app's address, `code_challenge` must be there: 43 characters of base64url. `code_challenge_method` may be left out, and is `S256` if not. With a path, both must be missing: a page never gets a code in its address. `Sec-Fetch-Site` isn't looked at for an app's address. *Why: browsers don't agree on what to say when an app opens them, and Firefox says `cross-site`. What comes back is worth nothing to whoever only sees it. What it costs: another site can send someone through their own provider, which makes their account here, or [links it by email](../references/providers.md#who-comes-in), without them choosing to.*

**A visit for an app has a cookie of its own**, `__Host-auth_app_flow` (`auth_app_flow` on `http:`), like the one [for a page](../references/providers.md). The callback takes either, and clears the one whose visit it found. No visit found: it clears neither. *Why: it must not end a page's own visit in the same browser.* The start and the callback are for browsers: an app's request there is `400 invalid_request`, also a `POST` to the callback of [a provider that posts a form](../references/providers.md).

**The code** is a [secret](../references/secrets.md) like any other, stored as a hash in `auth_token` with `purpose` `app_sign_in`, the user, the challenge and the provider. The account is found or made in the callback, in the same transaction. The trade, in this order:

1. `400 invalid_request` when the request is not an app's, or the verifier isn't 43 to 128 of `A-Z a-z 0-9 - . _ ~`.
2. Find the live row by the code's hash, its purpose **and** the hash of the verifier. None: `400 invalid_code`, whatever was wrong. A wrong verifier uses nothing up. *Why: whoever saw the code go by could otherwise shut the person out, and the verifier can't be guessed.*
3. In one transaction: update the user's row, delete the row of the code (none came back: `invalid_code`), and make the session. The user was deleted meanwhile, so the row has none: `invalid_code` too. So of two trades at once, one gets it.

Signing out everywhere ends such codes too, and so does whatever ends all sessions, such as a reset.

**What goes wrong** comes back to the app's address as `?error=<code>`, one of [the fixed codes](../references/providers.md). When the visit itself is unknown or too old, nobody knows which app it was: that ends on your page `/sign-in`, in the browser. The person closes it, and the app treats a closed browser as a cancelled sign-in.

## Linking a provider

The app is signed in, but the browser it opens is not. **So the browser only finds out who the person is at the provider, and the app does the linking:**

1. Open `GET /auth/providers/:provider?redirect_url=…&code_challenge=…`, as above. Only for an app's address: a page [starts with a POST](../references/providers.md).
2. The code that comes back has `purpose` `app_link`, and holds the provider and the id there. Nothing is linked, and nobody is signed in.
3. `POST /auth/providers/:provider/finish` with `{"code", "code_verifier"}` and the app's token, *[fresh](../references/sessions.md)*. In one transaction: take the user's row and check the session, use the code up, link. The code is for another provider, or for signing in: `invalid_code`. The provider's account is someone else's, or this user has another one there: `409 already_linked`, and the code is used up. Send the notice.

*Why not an address that already knows the account, good for one use: someone could start it for their own account and send you the address. You would open it, Google would let you through without asking, and your Google would open their account from then on. This way the code reaches your app, which never asked for it.*

## The app's address

`AUTH_APP_URLS` is a list with commas: `https://phone.example.com/signed-in,com.example.app:/signed-in`. Empty by default. Then no app can sign in with a provider, and everything else on this page still works.

- **Take an `https` address that the app has claimed** (Universal Links on iOS, App Links on Android). The phone checks with that host that it is your app. **Give it a host of its own, with no page that runs a script**: at most a plain one that says "open the app". *Why: where nothing has claimed the address, as on a computer, the browser opens it as a page. A script on the same host could start a visit, read the code, and have a token.* An address on `AUTH_URL` itself is refused, however it is written: `:443` and `:0443` are the same port, and a dot at the end of a host names the same host.
- **A scheme of your own** needs no setup on your site, but **any other app can claim the same one.** The verifier keeps it from trading a code that your app asked for. It can still start a visit of its own, look like yours, and get into the account of whoever goes through with it. If you take one, it must be a domain you own, backwards: `com.example.app:/signed-in`. One without a dot, such as `myapp:`, is refused, as RFC 8252 asks.

The setting is refused when an address is not whole: `https://` with a host and a path, or a scheme in lower case with a dot in it, then `:/`. Only the characters `!` to `~`, without `?`, `#`, `*`, `@` or `\`.

## Email and password

Signing in, up, with a code and resetting are the same calls. The links in mails open your pages in the browser. That is enough for a reset: the person then signs in in the app. For the rest, [codes](../references/codes.md) are the easiest, since they need no link. An app that wants to take the links itself claims those pages as App Links or Universal Links, reads `token` after the `#`, and finishes them with its own request. A link to change the email needs this, or a browser where the person is signed in too.

## Example: Flutter

*Not run: written from the packages' own docs.* With [`flutter_web_auth_2`](https://pub.dev/packages/flutter_web_auth_2), `flutter_secure_storage`, `crypto` and `http`. Its README says what to add for Android and iOS.

```dart
const api = 'https://app.example.com';
const storage = FlutterSecureStorage();

Future<bool> signInWith(String provider) async {
  final random = Random.secure();
  final verifier = _base64(List.generate(32, (_) => random.nextInt(256)));
  final challenge = _base64(sha256.convert(ascii.encode(verifier)).bytes);

  final back = Uri.parse(await FlutterWebAuth2.authenticate(
    url: Uri.parse('$api/auth/sign-in/$provider').replace(queryParameters: {
      'redirect_url': 'https://phone.example.com/signed-in',
      'code_challenge': challenge,
    }).toString(),
    callbackUrlScheme: 'https',
    options: const FlutterWebAuth2Options(httpsHost: 'phone.example.com', httpsPath: '/signed-in'),
  )); // Throws a PlatformException when the person closes it.
  if (back.queryParameters['error'] != null) return false; // One of the fixed codes.

  final answer = await http.post(
    Uri.parse('$api/auth/sign-in/token'),
    headers: {'Auth-Client': 'app', 'Content-Type': 'application/json'},
    body: jsonEncode({'code': back.queryParameters['code'], 'code_verifier': verifier}),
  );
  if (answer.statusCode != 200) return false;
  await storage.write(key: 'token', value: jsonDecode(answer.body)['token']);
  return true;
}

String _base64(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');

// From then on:
Future<http.Response> me() async => http.get(
      Uri.parse('$api/auth'),
      headers: {'Authorization': 'Bearer ${await storage.read(key: 'token')}'},
    );
```
