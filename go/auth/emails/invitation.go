package emails

// Not the organization's name: a stranger may have typed anything there. The page behind the link shows it.

const InvitationSubject = "You were invited to an organization"

type InvitationProps struct {
	URL string `json:"url" example:"https://app.example.com/invitation#token=example"`
}

const (
	invitationLead  = "Someone invited you to join their organization. Open this link to see which one."
	invitationAfter = "It works for 7 days, once, and only for this email address. If you didn't expect this, ignore it."
)

func InvitationText(props InvitationProps) string {
	return invitationLead + "\n\n" + props.URL + "\n\n" + invitationAfter + "\n"
}

func RenderInvitation(props InvitationProps) string {
	return layout("<p>" + invitationLead + "</p>" + button("See the invitation", props.URL) + small(invitationAfter))
}
