package emails

const ConfirmEmailSubject = "Confirm your email"

type ConfirmEmailProps struct {
	URL string `json:"url" example:"https://app.example.com/reset-password/finish#token=example"`
}

const (
	confirmEmailLead  = "There is an account with this address, but nobody has confirmed it yet. Open this link and choose a password to make it yours."
	confirmEmailAfter = "It works for 1 hour. Whoever used the account before is signed out. If you didn't ask for this, ignore it."
)

func ConfirmEmailText(props ConfirmEmailProps) string {
	return confirmEmailLead + "\n\n" + props.URL + "\n\n" + confirmEmailAfter + "\n"
}

func RenderConfirmEmail(props ConfirmEmailProps) string {
	return layout("<p>" + confirmEmailLead + "</p>" + button("Confirm and choose a password", props.URL) + small(confirmEmailAfter))
}
