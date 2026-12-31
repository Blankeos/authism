package emails

const ResetPasswordSubject = "Choose a new password"

type ResetPasswordProps struct {
	URL string `json:"url" example:"https://app.example.com/reset-password/finish#token=example"`
}

const (
	resetPasswordLead  = "Open this link to choose a new password."
	resetPasswordAfter = "It works for 1 hour. If you didn't ask for this, ignore it: nothing changed."
)

func ResetPasswordText(props ResetPasswordProps) string {
	return resetPasswordLead + "\n\n" + props.URL + "\n\n" + resetPasswordAfter + "\n"
}

func RenderResetPassword(props ResetPasswordProps) string {
	return layout("<p>" + resetPasswordLead + "</p>" + button("Choose a password", props.URL) + small(resetPasswordAfter))
}
