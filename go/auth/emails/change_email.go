package emails

const ChangeEmailSubject = "Confirm your new email"

type ChangeEmailProps struct {
	URL string `json:"url" example:"https://app.example.com/change-email/finish#token=example"`
}

const (
	changeEmailLead  = "Open this link, where you are signed in, to use this address for your account."
	changeEmailAfter = "It works for 1 hour. If you didn't ask for this, ignore it: nothing changes."
)

func ChangeEmailText(props ChangeEmailProps) string {
	return changeEmailLead + "\n\n" + props.URL + "\n\n" + changeEmailAfter + "\n"
}

func RenderChangeEmail(props ChangeEmailProps) string {
	return layout("<p>" + changeEmailLead + "</p>" + button("Use this address", props.URL) + small(changeEmailAfter))
}
