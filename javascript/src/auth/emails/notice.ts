import { button, layout } from "./layout"

export type Props = {
  /**
   * What happened, in one sentence of your own. Never anything a person typed.
   * @example "Your password was changed."
   */
  what: string
  /** @default "https://app.example.com/reset-password" */
  url: string
}

export const subject = ({ what }: Props) => what.replace(/\.$/, "")

export const text = ({ what, url }: Props) => `${what}

If this was you, there is nothing to do. If not, reset your password now:

${url}
`

export default function notice({ what, url }: Props) {
  return layout(`<p>${what}</p><p>If this was you, there is nothing to do. If not, reset your password now.</p>${button("Reset password", url)}`)
}
