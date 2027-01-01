package emails

const SignInCodeSubject = "Your code to sign in"

type SignInCodeProps struct {
	Code string `json:"code" example:"12345678"`
}

const (
	signInCodeHow   = "Type it on the page where you asked for it. It works once, for 10 minutes, and only in that browser."
	signInCodeAfter = "Nobody will ever ask you for it. If you didn't ask for this, ignore it."
)

func (props SignInCodeProps) spaced() string { return props.Code[:4] + " " + props.Code[4:] }

func SignInCodeText(props SignInCodeProps) string {
	return "Your code: " + props.spaced() + "\n\n" + signInCodeHow + "\n\n" + signInCodeAfter + "\n"
}

func RenderSignInCode(props SignInCodeProps) string {
	return layout("<p>Your code:</p>" +
		`<p style="margin:24px 0;font-size:32px;letter-spacing:2px">` + props.spaced() + "</p>" +
		"<p>" + signInCodeHow + "</p>" + small(signInCodeAfter))
}
