import { button, layout } from "./layout"

export type Props = {
  /**
   * What happened, in one sentence of your own. Never anything a person typed.
   * @example "Your password was changed."
   */
  what: string
  /** What helps if it wasn't them. A reset can't bring back a changed email, and leaves linked accounts in place. */
  advice: "reset" | "unlink" | "contact"
  /** Other ways into the account that are still there. @example ["Google"] */
  linked?: string[]
  /** @default "https://app.example.com" */
  app: string
}

/** Among `linked`: whoever had the account before may know it. */
export const PASSWORD = "A password"

const ADVICE = {
  reset: "If not, reset your password now.",
  unlink: "If not, reset your password now, sign in, and unlink it in your account.",
  contact: "If not, contact the people who run the app right away. Resetting your password won't help.",
}

const others = ({ linked = [] }: Props) =>
  linked.length ? `${linked.join(" and ")} can still open this account. If one of these isn't yours, ${linked.includes(PASSWORD) ? "reset the password, sign in and unlink the rest" : "sign in and unlink it"}.` : ""

const page = ({ advice, app }: Props) => (advice === "contact" ? app : `${app}/reset-password`)

export const subject = ({ what }: Props) => what.replace(/\.$/, "")

export const text = (props: Props) => `${props.what}

If this was you, there is nothing to do. ${ADVICE[props.advice]}
${others(props) && `\n${others(props)}\n`}
${page(props)}
`

export default function notice(props: Props) {
  const label = props.advice === "contact" ? "Open the app" : "Reset password"
  return layout(`<p>${props.what}</p><p>If this was you, there is nothing to do. ${ADVICE[props.advice]}</p>${others(props) && `<p>${others(props)}</p>`}${button(label, page(props))}`)
}
