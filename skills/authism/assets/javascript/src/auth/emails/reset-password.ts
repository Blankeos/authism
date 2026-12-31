import { button, layout } from "./layout"

export type Props = {
  /** @default "https://app.example.com/reset-password/finish#token=example" */
  url: string
}

export const subject = (_: Props) => "Choose a new password"

export const text = ({ url }: Props) => `Open this link to choose a new password.

${url}

It works for 1 hour. If you didn't ask for this, ignore it: nothing changed.
`

export default function resetPassword({ url }: Props) {
  return layout(`<p>Open this link to choose a new password.</p>${button("Choose a password", url)}<p style="color:#666666">It works for 1 hour. If you didn't ask for this, ignore it: nothing changed.</p>`)
}
