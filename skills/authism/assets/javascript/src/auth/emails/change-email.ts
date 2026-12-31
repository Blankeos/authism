import { button, layout } from "./layout"

export type Props = {
  /** @default "https://app.example.com/change-email/finish#token=example" */
  url: string
}

export const subject = (_: Props) => "Confirm your new email"

export const text = ({ url }: Props) => `Open this link, where you are signed in, to use this address for your account.

${url}

It works for 1 hour. If you didn't ask for this, ignore it: nothing changes.
`

export default function changeEmail({ url }: Props) {
  return layout(`<p>Open this link, where you are signed in, to use this address for your account.</p>${button("Use this address", url)}<p style="color:#666666">It works for 1 hour. If you didn't ask for this, ignore it: nothing changes.</p>`)
}
