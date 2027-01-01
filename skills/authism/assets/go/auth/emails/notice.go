package emails

import "strings"

// What helps if it wasn't them. A reset can't bring back a changed email, and leaves linked
// accounts in place.
const (
	AdviceReset   = "reset"
	AdviceUnlink  = "unlink"
	AdviceContact = "contact"
)

// Password goes into Linked when there is one: whoever had the account before may know it.
const Password = "A password"

type NoticeProps struct {
	// What happened, in one sentence of your own. Never anything a person typed.
	What   string `json:"what" example:"Your password was changed."`
	Advice string `json:"advice" default:"reset"`
	// Other ways into the account that are still there.
	Linked string `json:"linked" example:"Google"`
	App    string `json:"app" example:"https://app.example.com"`
}

func NoticeSubject(props NoticeProps) string { return strings.TrimSuffix(props.What, ".") }

func NoticeText(props NoticeProps) string {
	_, url := props.page()
	return strings.Join(append(props.paragraphs(), url), "\n\n") + "\n"
}

func RenderNotice(props NoticeProps) string {
	label, url := props.page()
	return layout("<p>" + strings.Join(props.paragraphs(), "</p><p>") + "</p>" + button(label, url))
}

func (props NoticeProps) paragraphs() []string {
	advice := map[string]string{
		AdviceReset:   "If not, reset your password now.",
		AdviceUnlink:  "If not, reset your password now, sign in, and unlink it in your account.",
		AdviceContact: "If not, contact the people who run the app right away. Resetting your password won't help.",
	}[props.Advice]
	said := []string{props.What, "If this was you, there is nothing to do. " + advice}
	if props.Linked != "" {
		rid := "sign in and unlink it"
		if strings.Contains(props.Linked, Password) {
			rid = "reset the password, sign in and unlink the rest"
		}
		said = append(said, props.Linked+" can still open this account. If one of these isn't yours, "+rid+".")
	}
	return said
}

func (props NoticeProps) page() (label, url string) {
	if props.Advice == AdviceContact {
		return "Open the app", props.App
	}
	return "Reset password", props.App + "/reset-password"
}
