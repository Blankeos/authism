import { button, layout } from "./layout"

export type Props = {
  /**
   * What happened, in one sentence of your own. Never anything a person typed.
   * @example "Your password was changed."
   */
  what: string
  /** What helps if it wasn't them. A reset can't bring back a changed email, and leaves linked accounts in place. */
  advice: "reset" | "unlink" | "contact"
  /** @default "https://app.example.com" */
  app: string
}

const ADVICE = {
  reset: "If not, reset your password now.",
  unlink: "If not, reset your password now, sign in, and unlink it in your account.",
  contact: "If not, contact the people who run the app right away. Resetting your password won't help.",
}

const page = ({ advice, app }: Props) => (advice === "contact" ? app : `${app}/reset-password`)

export const subject = ({ what }: Props) => what.replace(/\.$/, "")

export const text = (props: Props) => `${props.what}

If this was you, there is nothing to do. ${ADVICE[props.advice]}

${page(props)}
`

export default function notice(props: Props) {
  const label = props.advice === "contact" ? "Open the app" : "Reset password"
  return layout(`<p>${props.what}</p><p>If this was you, there is nothing to do. ${ADVICE[props.advice]}</p>${button(label, page(props))}`)
}
