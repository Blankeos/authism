import { layout } from "./layout"

export type Props = {
  /** @default "12345678" */
  code: string
}

const spaced = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`

export const subject = (_: Props) => "Your code to sign in"

export const text = ({ code }: Props) => `Your code: ${spaced(code)}

Type it on the page where you asked for it. It works once, for 10 minutes, and only in that browser.

Nobody will ever ask you for it. If you didn't ask for this, ignore it.
`

export default function signInCode({ code }: Props) {
  return layout(`<p>Your code:</p><p style="margin:24px 0;font-size:32px;letter-spacing:2px">${spaced(code)}</p><p>Type it on the page where you asked for it. It works once, for 10 minutes, and only in that browser.</p><p style="color:#666666">Nobody will ever ask you for it. If you didn't ask for this, ignore it.</p>`)
}
