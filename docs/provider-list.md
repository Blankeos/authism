---
title: Providers
description: Google, GitHub and 32 others to pick from, and how to add one. Which ones prove an email, and how each was checked.
---

Google, GitHub, Apple, Discord and 30 others to pick from. A new app starts with email, password and Google. Adding another is just asking your agent:

```text
Add Discord sign-in using https://github.com/Blankeos/authism
```

## Turn one on

1. **Paste its entry**, unchanged, from [`data/providers.json`](https://github.com/Blankeos/authism/blob/main/data/providers.json) into the `providers.json` in the app's auth folder. Leave the others there alone. Settings for a provider that isn't in there do nothing.
2. **Add its button** to the sign-in, sign-up and account pages. Pages that draw a button for each one that `/auth/methods` names have it already.
3. **Name its keys**, `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`, in `.env` and `.env.example`, empty until the person has them, and wherever the app's README lists them. A few providers need more: [the list](/provider-list#the-list) says which. `AUTH_URL` is needed once they are filled in: until then its line can stay commented out.
4. **Say which callback to register** at the provider: `AUTH_URL/auth/sign-in/<id>/callback`, such as `https://app.example.com/auth/sign-in/google/callback`.
5. **Test it.** Add its id to `providers` in the app's `authism.json`, and run `npx github:Blankeos/authism test` in the app's folder. [More on that](/testing). Then start the app: `/auth/methods` names the provider once its keys are set, and not before.
6. **Sign in with it once.** The entries were checked against the providers' docs, not with real keys.

```sh title=".env"
AUTH_URL=https://app.example.com
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
```

Someone whose account has the same email comes into that account, when the provider [proves the address](/provider-list#the-list). Several don't: their people start without an email. `AUTH_LINK_BY_EMAIL=off` turns that off: then they sign in first and link it themselves.

## How far to trust this list

Every provider is an entry in [one file](/spec/provider-data).

- **Checked** is the day its entry was read against the provider's own docs. **Tried** is whether someone has signed in with real keys. Nobody has, for any of them. Until you do, expect to find something.
- Try each one you switch on, and tell us with an [issue](https://github.com/Blankeos/authism/issues) what happened.
- Providers change their addresses. When one stops working, compare its entry with its docs first.

## The list

Unless the table says otherwise, the settings are `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`.

**Proves the email** says when the provider's word is good enough. Then the account has that email, and one that has it already is [linked by itself](/spec/providers#who-comes-in). Everybody else can sign in too, but their account has no email until they [confirm one](/frontend#accounts-without-an-email).

[//]: # (providers)

| Provider | Id | Proves the email | Good to know | Checked | Tried |
|---|---|---|---|---|---|
| [Amazon Cognito](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html) | `cognito` | never | An administrator of the pool can mark any address as verified. Also needs `COGNITO_DOMAIN`, `COGNITO_ISSUER`. `COGNITO_DOMAIN` is the pool's domain, `COGNITO_ISSUER` its exact issuer. After a change of issuer everyone is someone new here. | 2026-12-31 | no |
| [Apple](https://developer.apple.com/documentation/signinwithapplerestapi/request-an-authorization-to-the-sign-in-with-apple-server.) | `apple` | when it says verified | Apple verifies the address, and says so when it has not. A hidden address matches no account. Also needs `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`. Needs a paid developer account, and an https domain even for a first try. No client secret: `APPLE_PRIVATE_KEY` signs one each time. | 2026-12-31 | no |
| [Atlassian](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) | `atlassian` | never | The answer never says whether the email was verified, and unverified accounts exist. Add the User Identity API to the app, and switch on sharing. | 2026-12-31 | no |
| [Cloudflare](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/) | `cloudflare` | never | Accounts work before their email is verified, and the answer does not say. Choose `client_secret_post` for the client. It stays private until you prove its domain. | 2026-12-31 | no |
| [Discord](https://docs.discord.com/developers/topics/oauth2) | `discord` | when it says verified | The flag is about this very address, and accounts belong to people, not companies. | 2026-12-31 | no |
| [Dropbox](https://docs.dropboxapi.com/dropbox-api/docs/oidc) | `dropbox` | never | A team's admins can change a member's address, and the docs don't say what the flag means then. Tick the four scopes in the app's Permissions tab. | 2026-12-31 | no |
| [Facebook](https://developers.facebook.com/docs/graph-api/changelog) | `facebook` | never | Meta's docs never say that the owner of the address confirmed it. Opening it to the public may need a verified business. The version in the address lasts about two years. | 2026-12-31 | no |
| [Figma](https://developers.figma.com/docs/rest-api/oauth-apps/) | `figma` | never | Nothing in the docs says the email was verified. A public app needs Figma's review. | 2026-12-31 | no |
| [GitHub](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) | `github` | when it says verified | GitHub mails a link to the address first. Its docs don't say how company-managed accounts older than August 2024 were checked. | 2026-12-31 | no |
| [GitLab](https://docs.gitlab.com/api/oauth2/) | `gitlab` | on gitlab.com, when it says verified | On your own GitLab an administrator can skip the check. May have `GITLAB_DOMAIN`. `GITLAB_DOMAIN` is for your own GitLab. After a change everyone from the old one is someone new here. | 2026-12-31 | no |
| [Google](https://developers.google.com/identity/openid-connect/openid-connect) | `google` | for Gmail and Workspace addresses | Google calls itself the authority only for those. Any other address may have a new owner since Google checked it. | 2026-12-31 | no |
| [Hugging Face](https://huggingface.co/docs/hub/oauth) | `huggingface` | never | A company's own directory can set a member's address, and the docs don't say what "verified" means then. | 2026-12-31 | no |
| [Kakao](https://developers.kakao.com/docs/ko/kakaologin/rest-api) | `kakao` | never | Kakao itself advises against taking the same email for the same person. Switch on OpenID Connect in the app. Asking for the email needs a business app. | 2026-12-31 | no |
| [Kick](https://docs.kick.com/getting-started/generating-tokens-oauth2-flow.md) | `kick` | never | Nothing in the docs says the email was verified. | 2026-12-31 | no |
| [LINE](https://developers.line.biz/en/docs/line-login/integrate-line-login/) | `line` | never | The docs never say that the address in the answer was verified. The email needs an application in LINE's console. Take email out of the scope until then. | 2026-12-31 | no |
| [Linear](https://linear.app/developers/oauth-2-0-authentication) | `linear` | never | The API never says the email was verified. A person is somebody else in each workspace they choose. | 2026-12-31 | no |
| [LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2) | `linkedin` | when it says verified | LinkedIn verifies the member's main address itself, and only a verified one can replace it. Add the product "Sign in with LinkedIn using OpenID Connect". | 2026-12-31 | no |
| [Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) | `microsoft` | with the `xms_edov` claim | A company can put any address on an account. Only this claim says that the domain is proven. May have `MICROSOFT_TENANT`. Add the optional claims email and `xms_edov` to the ID token, or no Microsoft email ever counts. `MICROSOFT_TENANT` limits who may come in: organizations, consumers, or a tenant's id. With organizations, only Microsoft itself keeps personal accounts out. | 2026-12-31 | no |
| [Naver](https://developers.naver.com/docs/login/devguide/devguide.md) | `naver` | never | It is a contact address that the person can change to any other. What the profile holds is chosen in Naver's console. Going live needs a review. | 2026-12-31 | no |
| [Notion](https://developers.notion.com/guides/authorization/overview) | `notion` | never | A company's own directory can add people with an address, and the docs don't say what "verified" means then. Allow "User information with email addresses". | 2026-12-31 | no |
| [PayPal](https://developer.paypal.com/log-in/build.md) | `paypal` | never | PayPal's own pages disagree on the address and shape of this answer, so its flag is not enough to open an account. PayPal reviews every live app. Try it in a real app first: its docs name two addresses for the profile. | 2026-12-31 | no |
| [Polar](https://polar.sh/docs/integrate/oauth2/connect.md) | `polar` | never | The docs name the flag but don't explain it. Tells no name and no picture. | 2026-12-31 | no |
| [Railway](https://docs.railway.com/integrations/oauth/login-and-tokens.md) | `railway` | never | The docs never say that the address was verified. | 2026-12-31 | no |
| [Roblox](https://create.roblox.com/docs/cloud/auth/oauth2-reference) | `roblox` | never | It gives no email. Ten people at most, until Roblox has reviewed the app. | 2026-12-31 | no |
| [Salesforce](https://help.salesforce.com/s/articleView?id=xcloud.remoteaccess_using_userinfo_endpoint.htm&type=5) | `salesforce` | never | A company's admins set the address, and the docs don't say that the flag is cleared then. May have `SALESFORCE_DOMAIN`. `SALESFORCE_DOMAIN` is test.salesforce.com for sandboxes, or one company's own domain. | 2026-12-31 | no |
| [Slack](https://docs.slack.dev/authentication/sign-in-with-slack) | `slack` | never | A workspace's admins or its own directory can set a member's address. A person is somebody else in each workspace. Leave PKCE off in the app's settings. | 2026-12-31 | no |
| [Spotify](https://developer.spotify.com/business/documentation/web-api/reference/get-current-users-profile) | `spotify` | never | Spotify says there is no proof that the address belongs to the person. Only you and five named people can use a new app, until Spotify approves your business. | 2026-12-31 | no |
| [TikTok](https://developers.tiktok.com/docs/en/login-kit-web) | `tiktok` | never | It gives no email. `TIKTOK_CLIENT_ID` is the client key. Going live needs a review, and an https address. | 2026-12-31 | no |
| [Twitch](https://dev.twitch.tv/docs/authentication/getting-tokens-oidc/) | `twitch` | when it says verified | Twitch verifies the address itself, and sends none otherwise. | 2026-12-31 | no |
| [Vercel](https://vercel.com/docs/sign-in-with-vercel/authorization-server-api.md) | `vercel` | never | The docs show the flag but don't say when it is true. Choose `client_secret_post`, and allow the email and profile scopes in the app's settings. | 2026-12-31 | no |
| [VK](https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/api-description) | `vk` | never | The docs don't promise that every address they send was confirmed. Their "verified" is a badge for famous people. `VK_CLIENT_SECRET` is the app's service key. VK must verify your business and know your server's fixed IP address. | 2026-12-31 | no |
| [WeChat](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html) | `wechat` | never | It gives no email. `WECHAT_CLIENT_ID` is the AppID. Only for computers: people scan a code. WeChat must approve the account and the app. | 2026-12-31 | no |
| [X](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code) | `twitter` | never | X calls the address confirmed in one short line, and says no more about how. Needs prepaid credits: about one cent for each person and day. | 2026-12-31 | no |
| [Zoom](https://developers.zoom.us/docs/integrations/oauth/) | `zoom` | never | Its "verified" is about the Zoom account, not the email. Add the scope user:read:user to the app. People outside your own Zoom account need Zoom's review first. | 2026-12-31 | no |

[//]: # (end)

## Any other one

`OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` switch on one more provider that has OpenID Connect discovery, such as your company's own. `OIDC_NAME` is what the button says. The callback is `AUTH_URL/auth/oidc/callback`.

For anything else, [add an entry](/spec/provider-data#add-one).

## Left out

- **Reddit** stopped taking new apps in October 2026 and closes its public API in March 2027, as [TechCrunch](https://techcrunch.com/2026/09/30/reddit-is-killing-rss-feeds-ending-public-api-access-because-of-ai-bots/) and [PPC Land](https://ppc.land/reddit-to-halt-public-data-api-access-in-march-2027-as-14-000-apps-register/) report. Its own pages could not be read by our tools.
- **Paybin** has docs, but they don't say how to get a client, and its server refused our requests. Nothing about it could be confirmed.
