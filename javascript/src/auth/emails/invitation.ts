import { button, layout } from "./layout"

export type Props = {
  /** @default "https://app.example.com/invitation#token=example" */
  url: string
}

// Not the organization's name: a stranger may have typed anything there. The page behind the link shows it.

export const subject = (_: Props) => "You were invited to an organization"

export const text = ({ url }: Props) => `Someone invited you to join their organization. Open this link to see which one.

${url}

It works for 7 days, once, and only for this email address. If you didn't expect this, ignore it.
`

export default function invitation({ url }: Props) {
  return layout(`<p>Someone invited you to join their organization. Open this link to see which one.</p>${button("See the invitation", url)}<p style="color:#666666">It works for 7 days, once, and only for this email address. If you didn't expect this, ignore it.</p>`)
}
