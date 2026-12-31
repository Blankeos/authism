import { button, layout } from "./layout"

export type Props = {
  /** @default "https://app.example.com/sign-in" */
  url: string
}

export const subject = (_: Props) => "You already have an account"

export const text = ({ url }: Props) => `Someone, probably you, entered this address. It already has an account, so you can just sign in.

${url}

If you forgot your password, you can reset it there. If this wasn't you, ignore it: nothing changed.
`

export default function accountExists({ url }: Props) {
  return layout(`<p>Someone, probably you, entered this address. It already has an account, so you can just sign in.</p>${button("Sign in", url)}<p style="color:#666666">If you forgot your password, you can reset it there. If this wasn't you, ignore it: nothing changed.</p>`)
}
