package auth

import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strings"
	"time"

	"authism/auth/emails"
)

// The answer goes out before anyone looks the address up, so it can't tell whether there is an
// account.

func (a *Auth) mailSignUp(email string) {
	a.later("the sign-up mail was not sent", func(ctx context.Context) error {
		user, err := findUser(ctx, a.db, email)
		if err != nil {
			return err
		}
		if user == nil {
			token, err := a.makeCountedLink(ctx, signUp, email, nil)
			if err != nil || token == "" {
				return err
			}
			props := emails.SignUpProps{URL: a.link("/sign-up/finish", token)}
			return a.send(ctx, email, emails.SignUpSubject, emails.SignUpText(props), emails.RenderSignUp(props))
		}
		return a.sendTaken(ctx, user)
	})
}

func (a *Auth) mailReset(email string) {
	a.later("the reset mail was not sent", func(ctx context.Context) error {
		user, err := findUser(ctx, a.db, email)
		if err != nil || user == nil {
			return err
		}
		token, err := a.makeCountedLink(ctx, resetPassword, email, &user.id)
		if err != nil || token == "" {
			return err
		}
		props := emails.ResetPasswordProps{URL: a.link("/reset-password/finish", token)}
		return a.send(ctx, email, emails.ResetPasswordSubject, emails.ResetPasswordText(props), emails.RenderResetPassword(props))
	})
}

func (a *Auth) mailChangeEmail(email string, who *signedIn) {
	a.later("the change-email mail was not sent", func(ctx context.Context) error {
		taken, err := findUser(ctx, a.db, email)
		if err != nil {
			return err
		}
		if taken != nil {
			return a.sendTaken(ctx, taken)
		}
		// Signed out since the answer, by a reset perhaps? Then no link: it would outlive the session.
		var token string
		err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			user, err := hold(ctx, tx, who)
			if err != nil {
				return err
			}
			token, err = makeLink(ctx, tx, changeEmail, email, &user.id)
			return err
		})
		if err != nil {
			return err
		}
		props := emails.ChangeEmailProps{URL: a.link("/change-email/finish", token)}
		return a.send(ctx, email, emails.ChangeEmailSubject, emails.ChangeEmailText(props), emails.RenderChangeEmail(props))
	})
}

// sendTaken goes to an address that has an account: it says so, or helps the owner to take it back when
// nobody has proven it.
func (a *Auth) sendTaken(ctx context.Context, user *userRow) error {
	if user.confirmedAt == nil {
		return a.sendConfirm(ctx, user)
	}
	if room, err := hasRoom(ctx, a.db, "account_exists", user.email); err != nil || !room {
		return err
	}
	props := emails.AccountExistsProps{URL: a.settings.URL + "/sign-in"}
	return a.send(ctx, user.email, emails.AccountExistsSubject, emails.AccountExistsText(props), emails.RenderAccountExists(props))
}

// askToConfirm mails the owner of an address that nobody has shown the inbox of. When a limit is full,
// or there is no mail, nothing is sent, and the answer is the same.
func (a *Auth) askToConfirm(ctx context.Context, network string, user *userRow) error {
	if !a.settings.hasMail() {
		return nil
	}
	if err := a.countAsker(ctx, network); err != nil {
		var full *refusal
		if errors.As(err, &full) {
			return nil
		}
		return err
	}
	a.later("the confirm mail was not sent", func(ctx context.Context) error { return a.sendConfirm(ctx, user) })
	return nil
}

// sendConfirm sends a reset link: whoever holds the inbox chooses the password, and whoever made
// the account with someone else's address is out.
func (a *Auth) sendConfirm(ctx context.Context, user *userRow) error {
	token, err := a.makeCountedLink(ctx, resetPassword, user.email, &user.id)
	if err != nil || token == "" {
		return err
	}
	props := emails.ConfirmEmailProps{URL: a.link("/reset-password/finish", token)}
	return a.send(ctx, user.email, emails.ConfirmEmailSubject, emails.ConfirmEmailText(props), emails.RenderConfirmEmail(props))
}

func (a *Auth) mailCode(email, code string) {
	a.later("the code was not sent", func(ctx context.Context) error {
		props := emails.SignInCodeProps{Code: code}
		return a.send(ctx, email, emails.SignInCodeSubject, emails.SignInCodeText(props), emails.RenderSignInCode(props))
	})
}

func (a *Auth) mailInvitation(email, token string) {
	a.later("the invitation was not sent", func(ctx context.Context) error {
		props := emails.InvitationProps{URL: a.link("/invitation", token)}
		return a.send(ctx, email, emails.InvitationSubject, emails.InvitationText(props), emails.RenderInvitation(props))
	})
}

// mailNotice tells the owner what changed, in case it wasn't them. An address nobody proved gets
// none: it may be a stranger's.
func (a *Auth) mailNotice(user *userRow, what, advice string, linked ...string) {
	if !a.settings.hasMail() || user.email == "" || user.confirmedAt == nil {
		return
	}
	a.later("a notice was not sent", func(ctx context.Context) error {
		props := emails.NoticeProps{What: what, Advice: advice, Linked: strings.Join(linked, " and "), App: a.settings.URL}
		return a.send(ctx, user.email, emails.NoticeSubject(props), emails.NoticeText(props), emails.RenderNotice(props))
	})
}

// link builds an address from the settings only. What follows a # is never sent to a server.
func (a *Auth) link(page, token string) string { return a.settings.URL + page + "#token=" + token }

func (a *Auth) send(ctx context.Context, to, subject, text, html string) error {
	s := a.settings.smtp
	if a.settings.confirm == "terminal" {
		fmt.Printf("\n--- mail to %s: %s\n%s---\n\n", to, subject, text)
		return nil
	}
	message, err := writeMail(s.from, to, subject, text, html)
	if err != nil {
		return err
	}
	err = s.deliver(ctx, to, message)
	said, _ := errors.AsType[*textproto.Error](err)
	// From 400 to 499 means "not now": too many connections, perhaps with one that we just closed.
	for _, pause := range []time.Duration{0, time.Second, 3 * time.Second} {
		if said == nil || said.Code < 400 || said.Code > 499 {
			break
		}
		select {
		case <-time.After(pause):
		case <-ctx.Done():
			return ctx.Err()
		}
		err = s.deliver(ctx, to, message)
		said, _ = errors.AsType[*textproto.Error](err)
	}
	// The server's own words often repeat the address, so only its code goes into the log.
	if said != nil {
		return fmt.Errorf("the mail server said %d", said.Code)
	}
	if _, ok := errors.AsType[textproto.ProtocolError](err); ok {
		return errors.New("the mail server said something that isn't SMTP")
	}
	return err
}

func writeMail(from *mail.Address, to, subject, text, html string) ([]byte, error) {
	var body bytes.Buffer
	parts := multipart.NewWriter(&body)
	for _, part := range []struct{ kind, content string }{{"text/plain", text}, {"text/html", html}} {
		w, err := parts.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {part.kind + "; charset=utf-8"},
			"Content-Transfer-Encoding": {"quoted-printable"},
		})
		if err != nil {
			return nil, err
		}
		q := quotedprintable.NewWriter(w)
		if _, err := q.Write([]byte(part.content)); err != nil {
			return nil, err
		}
		if err := q.Close(); err != nil {
			return nil, err
		}
	}
	if err := parts.Close(); err != nil {
		return nil, err
	}

	_, domain, _ := strings.Cut(from.Address, "@")
	var message bytes.Buffer
	for _, header := range [][2]string{
		{"From", from.String()},
		{"To", "<" + to + ">"},
		{"Subject", mime.QEncoding.Encode("utf-8", subject)},
		{"Date", time.Now().Format(time.RFC1123Z)},
		{"Message-ID", "<" + newID() + "@" + domain + ">"},
		{"Auto-Submitted", "auto-generated"},
		{"MIME-Version", "1.0"},
		{"Content-Type", `multipart/alternative; boundary="` + parts.Boundary() + `"`},
	} {
		message.WriteString(header[0] + ": " + header[1] + "\r\n")
	}
	message.WriteString("\r\n")
	message.Write(body.Bytes())
	return message.Bytes(), nil
}

// deliver talks to the mail server. Everything together gets 30 seconds.
func (s *smtpSettings) deliver(ctx context.Context, to string, message []byte) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	secure := &tls.Config{ServerName: s.host}
	address := net.JoinHostPort(s.host, s.port)

	var conn net.Conn
	var err error
	if s.tls == "tls" {
		conn, err = (&tls.Dialer{Config: secure}).DialContext(ctx, "tcp", address)
	} else {
		conn, err = (&net.Dialer{}).DialContext(ctx, "tcp", address)
	}
	if err != nil {
		return err
	}
	defer conn.Close()
	// net/smtp knows no context: ending ours closes the connection under it.
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()

	client, err := smtp.NewClient(conn, s.host)
	if err != nil {
		return err
	}
	// Some servers turn away the "localhost" that net/smtp says by itself.
	_, domain, _ := strings.Cut(s.from.Address, "@")
	if err := client.Hello(domain); err != nil {
		return err
	}
	if s.tls == "starttls" {
		// Fails when the server doesn't offer it, rather than go on in the open.
		if err := client.StartTLS(secure); err != nil {
			return err
		}
	}
	if s.user != "" {
		if err := client.Auth(smtp.PlainAuth("", s.user, s.password, s.host)); err != nil {
			return err
		}
	}
	if err := client.Mail(s.from.Address); err != nil {
		return err
	}
	if err := client.Rcpt(to); err != nil {
		return err
	}
	w, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write(message); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	// The mail is theirs now, whatever they say to this, and however long they take.
	conn.SetDeadline(time.Now().Add(time.Second))
	client.Quit()
	return nil
}
