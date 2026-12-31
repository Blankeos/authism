// A pretend mail server: keeps every message, sends none.
import net from "node:net"

export type Mail = { to: string; subject: string; text: string; html: string; raw: string }

export class MailServer {
  port = 0
  /** Wait this long before answering a connection and before taking a mail, to see whether anyone is made to wait for it. */
  delay = 0
  /** More connections than this at once are turned away, as real mail servers do. */
  most = Infinity
  /** After this many mails on one connection it wants a new one, and says so with `full`. */
  each = Infinity
  full = "421 too many mails on this connection"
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
          for (const address of to) {
            const mail = { to: address, ...read(raw), raw }
            this.mails.push(mail)
            this.onMail(mail)
          }
          to = []
          if (this.delay) setTimeout(() => say("250 kept"), this.delay)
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
        if (verb === "MAIL" && taken++ >= this.each) {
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

  /** The newest mail to this address that arrived after `since`, waiting a little for it. */
  async wait(to: string, since = 0, which = (_: Mail) => true): Promise<Mail> {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const mail = this.mails.slice(since).findLast((m) => m.to === to && which(m))
      if (mail) return mail
      await Bun.sleep(10)
    }
    throw new Error(`No such mail to ${to} within 5 seconds`)
  }

  async none(to: string, since = 0) {
    await Bun.sleep(400)
    return !this.mails.slice(since).some((m) => m.to === to)
  }
}

/** The token in a mail's link, and the page the link opens. */
export function linkIn(mail: Mail) {
  const found = /(https?:\/\/[^\s"<>#]+)#token=([A-Za-z0-9_-]+)/.exec(mail.text)
  return found ? { page: found[1]!, token: found[2]! } : null
}

/** The eight digits in a mail, shown as two groups. */
export function codeIn(mail: Mail) {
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
