import { button, layout } from "./layout"

export type Props = {
  /** @default "https://app.example.com/reset-password/finish#token=example" */
  url: string
}

export const subject = (_: Props) => "Confirm your email"

export const text = ({ url }: Props) => `There is an account with this address, but nobody has confirmed it by mail yet. Open this link and choose a password to make it yours.

${url}

It works for 1 hour. Whoever used the account before is signed out. If you didn't ask for this, ignore it.
`

export default function confirmEmail({ url }: Props) {
  return layout(`<p>There is an account with this address, but nobody has confirmed it by mail yet. Open this link and choose a password to make it yours.</p>${button("Confirm and choose a password", url)}<p style="color:#666666">It works for 1 hour. Whoever used the account before is signed out. If you didn't ask for this, ignore it.</p>`)
}
