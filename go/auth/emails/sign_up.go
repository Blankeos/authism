package emails

const SignUpSubject = "Finish signing up"

type SignUpProps struct {
	URL string `json:"url" example:"https://app.example.com/sign-up/finish#token=example"`
}

const (
	signUpLead  = "Open this link to choose a password and finish signing up."
	signUpAfter = "It works for 24 hours. If you didn't ask for this, ignore it: there is no account."
)

func SignUpText(props SignUpProps) string {
	return signUpLead + "\n\n" + props.URL + "\n\n" + signUpAfter + "\n"
}

func RenderSignUp(props SignUpProps) string {
	return layout("<p>" + signUpLead + "</p>" + button("Finish signing up", props.URL) + small(signUpAfter))
}
