---
title: Providers
description: The 34 providers that work from settings alone, which ones link by themselves, and how each was checked.
---

Set a provider's id and secret, and it is on. No code: every one is an entry in [one file](/spec/provider-data).

```sh title=".env"
AUTH_URL=https://app.example.com
DISCORD_CLIENT_ID=…
DISCORD_CLIENT_SECRET=…
```

Register `AUTH_URL/auth/<id>/callback` as the callback, such as `https://app.example.com/auth/discord/callback`. Unless the table says otherwise, the variables are `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`.

## How far to trust this list

- **Checked** is the day its entry was read against the provider's own docs. **Tried** is whether someone has signed in with real keys. Nobody has, for any of them. Until you do, expect to find something.
- Try each one you switch on, and tell us with an [issue](https://github.com/Blankeos/authism/issues) what happened.
- Providers change their addresses. When one stops working, compare its entry with its docs first.

## The list

**Email** says what you get. *Proven* means the provider says that it checked the address, and only then does the account have an email. Otherwise the account has none until the person [confirms one](/frontend#accounts-without-an-email).

**Links by itself** is whether it may open an account that has the same email already. [The rule](/spec/providers#who-comes-in).

[//]: # (providers)

| Provider | Id | Email | Links by itself | Good to know | Checked | Tried |
|---|---|---|---|---|---|---|
| [Amazon Cognito](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html) | `cognito` | proven, or none | never | An administrator of the pool can mark any address as verified. Also needs `COGNITO_DOMAIN`, `COGNITO_ISSUER`. `COGNITO_DOMAIN` is the pool's domain, `COGNITO_ISSUER` its exact issuer. | 2026-12-31 | no |
| [Apple](https://developer.apple.com/documentation/signinwithapplerestapi/request-an-authorization-to-the-sign-in-with-apple-server.) | `apple` | proven, or none | when it says verified | Apple verifies the address, and says so when it has not. A hidden address matches no account. Also needs `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`. Needs a paid developer account, and an https domain even for a first try. No client secret: `APPLE_PRIVATE_KEY` signs one each time. | 2026-12-31 | no |
| [Atlassian](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) | `atlassian` | not proven | never | The answer never says whether the email was verified, and unverified accounts exist. Add the User Identity API to the app, and switch on sharing. | 2026-12-31 | no |
| [Cloudflare](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/) | `cloudflare` | not proven | never | Accounts work before their email is verified, and the answer does not say. Choose `client_secret_post` for the client. It stays private until you prove its domain. | 2026-12-31 | no |
| [Discord](https://docs.discord.com/developers/topics/oauth2) | `discord` | proven, or none | when it says verified | The flag is about this very address, and accounts belong to people, not companies. | 2026-12-31 | no |
| [Dropbox](https://docs.dropboxapi.com/dropbox-api/docs/oidc) | `dropbox` | proven, or none | when it says verified | Dropbox makes people prove the inbox before this kind of sign-in finishes. Tick the four scopes in the app's Permissions tab. | 2026-12-31 | no |
| [Facebook](https://developers.facebook.com/docs/graph-api/changelog) | `facebook` | not proven | never | Meta's docs never say that the owner of the address confirmed it. Opening it to the public may need a verified business. The version in the address lasts about two years. | 2026-12-31 | no |
| [Figma](https://developers.figma.com/docs/rest-api/oauth-apps/) | `figma` | not proven | never | Nothing in the docs says the email was verified. A public app needs Figma's review. | 2026-12-31 | no |
| [GitHub](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) | `github` | proven, or none | when it says verified | GitHub mails a link to the address first. Its docs don't say how company-managed accounts older than August 2024 were checked. | 2026-12-31 | no |
| [GitLab](https://docs.gitlab.com/api/oauth2/) | `gitlab` | proven, or none | on gitlab.com, when it says verified | On your own GitLab an administrator can skip the check. May have `GITLAB_DOMAIN`. `GITLAB_DOMAIN` is for your own GitLab. Never change it later: the ids belong to that server. | 2026-12-31 | no |
| [Google](https://developers.google.com/identity/openid-connect/openid-connect) | `google` | proven, or none | for Gmail and Workspace addresses | Google calls itself the authority only for those. Any other address may have a new owner since Google checked it. | 2026-12-31 | no |
| [Hugging Face](https://huggingface.co/docs/hub/oauth) | `huggingface` | proven, or none | never | A company's own directory can set a member's address, and the docs don't say what "verified" means then. | 2026-12-31 | no |
| [Kakao](https://developers.kakao.com/docs/ko/kakaologin/rest-api) | `kakao` | proven, or none | never | Kakao itself advises against taking the same email for the same person. Switch on OpenID Connect in the app. Asking for the email needs a business app. | 2026-12-31 | no |
| [Kick](https://docs.kick.com/getting-started/generating-tokens-oauth2-flow.md) | `kick` | not proven | never | Nothing in the docs says the email was verified. | 2026-12-31 | no |
| [LINE](https://developers.line.biz/en/docs/line-login/integrate-line-login/) | `line` | not proven | never | The docs never say that the address in the answer was verified. The email needs an application in LINE's console. Take email out of the scope until then. | 2026-12-31 | no |
| [Linear](https://linear.app/developers/oauth-2-0-authentication) | `linear` | not proven | never | The API never says the email was verified. A person is somebody else in each workspace they choose. | 2026-12-31 | no |
| [LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2) | `linkedin` | proven, or none | when it says verified | LinkedIn verifies the member's main address itself, and only a verified one can replace it. Add the product "Sign in with LinkedIn using OpenID Connect". | 2026-12-31 | no |
| [Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) | `microsoft` | proven, or none | with the `xms_edov` claim | A company can put any address on an account. Only this claim says that the domain is proven. May have `MICROSOFT_TENANT`. Add the optional claims email and `xms_edov` to the ID token, or no Microsoft email ever counts. `MICROSOFT_TENANT` limits who may come in. | 2026-12-31 | no |
| [Naver](https://developers.naver.com/docs/login/devguide/devguide.md) | `naver` | not proven | never | It is a contact address that the person can change to any other. What the profile holds is chosen in Naver's console. Going live needs a review. | 2026-12-31 | no |
| [Notion](https://developers.notion.com/guides/authorization/overview) | `notion` | proven, or none | never | A company's own directory can add people with an address, and the docs don't say what "verified" means then. Allow "User information with email addresses". | 2026-12-31 | no |
| [PayPal](https://developer.paypal.com/log-in/build.md) | `paypal` | proven, or none | never | PayPal's own pages disagree on the address and shape of this answer, so its flag is not enough to open an account. PayPal reviews every live app. Try it in a real app first: its docs name two addresses for the profile. | 2026-12-31 | no |
| [Polar](https://polar.sh/docs/integrate/oauth2/connect.md) | `polar` | proven, or none | never | The docs name the flag but don't explain it. Tells no name and no picture. | 2026-12-31 | no |
| [Railway](https://docs.railway.com/integrations/oauth/login-and-tokens.md) | `railway` | not proven | never | The docs never say that the address was verified. | 2026-12-31 | no |
| [Roblox](https://create.roblox.com/docs/cloud/auth/oauth2-reference) | `roblox` | none | never | It gives no email. Ten people at most, until Roblox has reviewed the app. | 2026-12-31 | no |
| [Salesforce](https://help.salesforce.com/s/articleView?id=xcloud.remoteaccess_using_userinfo_endpoint.htm&type=5) | `salesforce` | proven, or none | never | A company's admins set the address, and the docs don't say that the flag is cleared then. May have `SALESFORCE_DOMAIN`. `SALESFORCE_DOMAIN` is test.salesforce.com for sandboxes, or one company's own domain. | 2026-12-31 | no |
| [Slack](https://docs.slack.dev/authentication/sign-in-with-slack) | `slack` | proven, or none | never | A workspace's admins or its own directory can set a member's address. A person is somebody else in each workspace. Leave PKCE off in the app's settings. | 2026-12-31 | no |
| [Spotify](https://developer.spotify.com/business/documentation/web-api/reference/get-current-users-profile) | `spotify` | not proven | never | Spotify says there is no proof that the address belongs to the person. Only you and five named people can use a new app, until Spotify approves your business. | 2026-12-31 | no |
| [TikTok](https://developers.tiktok.com/docs/en/login-kit-web) | `tiktok` | none | never | It gives no email. `TIKTOK_CLIENT_ID` is the client key. Going live needs a review, and an https address. | 2026-12-31 | no |
| [Twitch](https://dev.twitch.tv/docs/authentication/getting-tokens-oidc/) | `twitch` | proven, or none | when it says verified | Twitch verifies the address itself, and sends none otherwise. | 2026-12-31 | no |
| [Vercel](https://vercel.com/docs/sign-in-with-vercel/authorization-server-api.md) | `vercel` | proven, or none | never | The docs show the flag but don't say when it is true. Choose `client_secret_post`, and allow the email and profile scopes in the app's settings. | 2026-12-31 | no |
| [VK](https://id.vk.ru/about/business/go/docs/ru/vkid/latest/vk-id/connection/api-description) | `vk` | not proven | never | The docs don't promise that every address they send was confirmed. Their "verified" is a badge for famous people. `VK_CLIENT_SECRET` is the app's service key. VK must verify your business and know your server's fixed IP address. | 2026-12-31 | no |
| [WeChat](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html) | `wechat` | none | never | It gives no email. `WECHAT_CLIENT_ID` is the AppID. Only for computers: people scan a code. WeChat must approve the account and the app. | 2026-12-31 | no |
| [X](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code) | `twitter` | proven, or none | never | X calls the address confirmed in one short line, and says no more about how. Needs prepaid credits: about one cent for each person and day. | 2026-12-31 | no |
| [Zoom](https://developers.zoom.us/docs/integrations/oauth/) | `zoom` | not proven | never | Its "verified" is about the Zoom account, not the email. Add the scope user:read:user to the app. People outside your own Zoom account need Zoom's review first. | 2026-12-31 | no |

[//]: # (end)

## Any other one

`OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` switch on one more provider that has OpenID Connect discovery, such as your company's own. `OIDC_NAME` is what the button says. The callback is `AUTH_URL/auth/oidc/callback`.

For anything else, [add an entry](/spec/provider-data#add-one).

## Left out

- **Reddit** stopped taking new apps in October 2026 and closes its public API in March 2027, as [TechCrunch](https://techcrunch.com/2026/09/30/reddit-is-killing-rss-feeds-ending-public-api-access-because-of-ai-bots/) and [PPC Land](https://ppc.land/reddit-to-halt-public-data-api-access-in-march-2027-as-14-000-apps-register/) report. Its own pages could not be read by our tools.
- **Paybin** has docs, but they don't say how to get a client, and its server refused our requests. Nothing about it could be confirmed.
