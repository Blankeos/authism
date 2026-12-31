import { button, layout } from "./layout"

export type Props = {
  /** @default "https://app.example.com/sign-up/finish#token=example" */
  url: string
}

export const subject = (_: Props) => "Finish signing up"

export const text = ({ url }: Props) => `Open this link to choose a password and finish signing up.

${url}

It works for 24 hours. If you didn't ask for this, ignore it: there is no account.
`

export default function signUp({ url }: Props) {
  return layout(`<p>Open this link to choose a password and finish signing up.</p>${button("Finish signing up", url)}<p style="color:#666666">It works for 24 hours. If you didn't ask for this, ignore it: there is no account.</p>`)
}
