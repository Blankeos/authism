// A pretend mail server: keeps every message, sends none.
import net from "node:net"
import { AUTHISM } from "./config"

export type Mail = { to: string; subject: string; text: string; html: string; raw: string }

export class MailServer {
  port = 0
  /** Wait this long before answering a connection and before taking a mail, to see whether anyone is made to wait for it. */
  delay = 0
  /** Or until this is over, however long it takes, also on a connection that is open already. */
  held?: Promise<void>
  /** More connections than this at once are turned away, as real mail servers do. */
  most = Infinity
  /** After this many mails on one connection it wants a new one, and says so with `full`. */
  each = Infinity
  full = "421 too many mails on this connection"
  /** Or it closes that connection without a word: when the next mail begins, or in place of saying that it was kept. */
  silent?: "at first" | "at last"
  /** Says no to this address, and repeats it, as real ones do. */
  unknown = ""
  mails: Mail[] = []
  /** Called for each mail that arrives. */
  onMail = (_: Mail) => {}
  private open = 0
  private server = net.createServer((socket) => {
    this.open++
    socket.on("close", () => this.open--)
    if (this.open > this.most) return void socket.end("421 too many connections\r\n")
    void this.talk(socket)
  })

  async start(port = 0, host = "127.0.0.1") {
    await new Promise<void>((done) => this.server.listen(port, host, done))
    this.port = (this.server.address() as net.AddressInfo).port
    return this
  }

  stop() {
    this.server.close()
  }

  private async talk(socket: net.Socket) {
    socket.on("error", () => {})
    if (this.delay) await Bun.sleep(this.delay)
    if (this.held) await this.held
    const say = (line: string) => socket.write(`${line}\r\n`)
    let buffer = ""
    let to: string[] = []
    let inBody = false
    let taken = 0
    say("220 pretend")
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1")
      for (;;) {
        if (inBody) {
          const end = buffer.indexOf("\r\n.\r\n")
          if (end < 0) return
          const raw = buffer.slice(0, end).replace(/\r\n\.\./g, "\r\n.")
          buffer = buffer.slice(end + 5)
          inBody = false
          if (this.silent === "at last" && taken > this.each) return void socket.destroy()
          for (const address of to) {
            const mail = { to: address, ...read(raw), raw }
            this.mails.push(mail)
            this.onMail(mail)
          }
          to = []
          if (this.held) void this.held.then(() => say("250 kept"))
          else if (this.delay) setTimeout(() => say("250 kept"), this.delay)
          else say("250 kept")
          continue
        }
        const end = buffer.indexOf("\r\n")
        if (end < 0) return
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const verb = line.slice(0, 4).toUpperCase()
        const address = verb === "RCPT" ? (/<(.*)>/.exec(line)?.[1] ?? "") : ""
        if (address && address === this.unknown) {
          say(`550 5.1.1 <${address}>: no such person here`)
          continue
        }
        if (verb === "MAIL" && taken++ >= this.each && this.silent !== "at last") {
          if (this.silent) return void socket.destroy()
          say(this.full)
          if (this.full.startsWith("421")) socket.end()
          continue
        }
        if (address) to.push(address)
        if (verb === "DATA") {
          inBody = true
          say("354 go on")
        } else if (verb === "QUIT") {
          say("221 bye")
          socket.end()
        } else say("250 ok")
      }
    })
  }

  /** A mail that came as a call to a mail service, whichever that is: whoever it is for, and all of its words. */
  async take(body: string, form: boolean) {
    if (this.delay) await Bun.sleep(this.delay)
    const to = new Set<string>()
    const words: string[] = []
    const look = (value: unknown, path: string) => {
      if (typeof value === "object" && value !== null) for (const [key, one] of Object.entries(value)) look(one, `${path}.${key}`)
      if (typeof value !== "string") return
      words.push(value)
      if (!/(^|\.)(to|cc|bcc|toaddresses|recipients?|personalizations|destination|messages)\b/i.test(path) || /from|sender|reply|html|text|subject|body/i.test(path)) return
      for (const [address] of value.matchAll(/[^\s<>,"]+@[^\s<>,"]+/g)) to.add(address.toLowerCase())
    }
    look(form ? Object.fromEntries(new URLSearchParams(body)) : JSON.parse(body), "")
    const text = words.join("\n")
    for (const address of to) {
      const mail = { to: address, subject: "", text, html: text, raw: body }
      this.mails.push(mail)
      this.onMail(mail)
    }
  }

  /** The newest mail to this address that arrived after `since`, waiting a little for it. */
  async wait(to: string, since = 0, which = (_: Mail) => true): Promise<Mail> {
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const mail = this.mails.slice(since).findLast((m) => m.to === to && which(m))
      if (mail) return mail
      await Bun.sleep(10)
    }
    throw new Error(`No such mail to ${to} within 10 seconds`)
  }
}

/** The token in a mail's link, and the page the link opens. */
export function linkIn(mail: Mail) {
  if (!AUTHISM) return anyLinkIn(mail)
  const found = /(https?:\/\/[^\s"<>#]+)#token=([A-Za-z0-9_-]+)/.exec(mail.text)
  return found ? { page: found[1]!, token: found[2]! } : null
}

/** Another app's link may look like anything: the first address with something in it that nobody could guess, or short of that, anything named like a token. */
function anyLinkIn({ text, html }: Mail) {
  const links = [...`${text}\n${html}`.replace(/&amp;|&#38;/g, "&").matchAll(/https?:\/\/[^\s"'<>)\]]+/g)].map(([link]) => new URL(link))
  const parts = links.flatMap((url) => [
    ...[url.searchParams, new URLSearchParams(url.hash.slice(1))].flatMap((all) => [...all].map(([name, value]) => ({ url, name, value }))),
    { url, name: "", value: url.pathname.split("/").at(-1)! },
  ])
  const found = parts.find(({ name, value }) => /token|code|key|secret|otp|^t$/i.test(name) && value) ?? parts.find(({ value }) => /^[\w.~-]{16,}$/.test(value) && /\d/.test(value))
  return found ? { page: found.url.toString(), token: found.value } : null
}

/** The eight digits in a mail, shown as two groups. */
export function codeIn(mail: Mail) {
  if (!AUTHISM) {
    const seen = `${mail.text}\n${mail.html}`.replace(/<(style|head)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/https?:\/\/\S+/g, " ")
    return /(?<![\w#.-])(\d{3}[ -]?\d{3}|\d{4} ?\d{4}|\d{4,8})(?![\w.-]*\w)/.exec(seen)?.[1]!.replace(/\D/g, "") ?? null
  }
  const found = /\b(\d{4}) (\d{4})\b/.exec(mail.text)
  return found ? `${found[1]}${found[2]}` : null
}

function read(raw: string) {
  const { headers, body } = split(raw)
  return { subject: headers.subject ?? "", text: part("text/plain", headers, body) ?? "", html: part("text/html", headers, body) ?? "" }
}

function split(raw: string) {
  const gap = raw.indexOf("\r\n\r\n")
  const headers: Record<string, string> = {}
  for (const line of raw.slice(0, gap).replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const colon = line.indexOf(":")
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim()
  }
  return { headers, body: raw.slice(gap + 4) }
}

/** The first part of this type. */
function part(wanted: string, headers: Record<string, string>, body: string): string | undefined {
  const type = headers["content-type"] ?? "text/plain"
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1]
  if (boundary) {
    for (const piece of body.split(`--${boundary}`).slice(1, -1)) {
      const inner = split(piece.replace(/^\r\n/, ""))
      const text = part(wanted, inner.headers, inner.body)
      if (text !== undefined) return text
    }
    return undefined
  }
  if (!type.toLowerCase().startsWith(wanted)) return undefined
  const how = (headers["content-transfer-encoding"] ?? "").toLowerCase()
  if (how === "base64") return Buffer.from(body, "base64").toString("utf8")
  if (how === "quoted-printable")
    return Buffer.from(
      body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
      "latin1",
    ).toString("utf8")
  return Buffer.from(body, "latin1").toString("utf8")
}
