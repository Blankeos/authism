package emails

const AccountExistsSubject = "You already have an account"

type AccountExistsProps struct {
	URL string `json:"url" example:"https://app.example.com/sign-in"`
}

const (
	accountExistsLead  = "Someone, probably you, entered this address. It already has an account, so you can just sign in."
	accountExistsAfter = "If you forgot your password, you can reset it there. If this wasn't you, ignore it: nothing changed."
)

func AccountExistsText(props AccountExistsProps) string {
	return accountExistsLead + "\n\n" + props.URL + "\n\n" + accountExistsAfter + "\n"
}

func RenderAccountExists(props AccountExistsProps) string {
	return layout("<p>" + accountExistsLead + "</p>" + button("Sign in", props.URL) + small(accountExistsAfter))
}
