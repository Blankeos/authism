package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

// The endpoints of level 2. Which organization is meant is always in the address, never in the session.

// organized keeps them, and their tables, out of an app that didn't switch them on.
func (a *Auth) organized(next handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		if !a.settings.organizations {
			return methodOff()
		}
		return next(w, r)
	}
}

func (a *Auth) getOrganizations(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	rows, err := a.db.QueryContext(r.Context(), `
		SELECT auth_organization.id, name, role, auth_organization.created_at
		FROM auth_member JOIN auth_organization ON auth_organization.id = organization_id
		WHERE user_id = $1 ORDER BY auth_organization.created_at, auth_organization.id`, who.user.id)
	if err != nil {
		return err
	}
	defer rows.Close()
	all := []Organization{}
	for rows.Next() {
		var o Organization
		if err := rows.Scan(&o.ID, &o.Name, &o.Role, &o.CreatedAt); err != nil {
			return err
		}
		all = append(all, o)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]any{"organizations": all})
}

func readNameField(r *http.Request) (*string, error) {
	var body struct {
		Name *string `json:"name"`
	}
	err := errors.Join(readFields(r, &body), need(body.Name))
	return body.Name, err
}

func (a *Auth) postOrganizations(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	typed, err := readNameField(r)
	if err != nil {
		return err
	}
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	name, err := readName(typed)
	if err != nil {
		return err
	}
	if err := a.countOrganization(ctx, who.user.id); err != nil {
		return err
	}
	o := &Organization{ID: newID(), Name: *name, Role: Owner, CreatedAt: now()}
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		// Their row first: deleting the account at this moment would leave an organization that nobody owns.
		user, err := hold(ctx, tx, who)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO auth_organization (id, name, created_at, updated_at) VALUES ($1, $2, $3, $4)",
			o.ID, o.Name, o.CreatedAt, o.CreatedAt)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO auth_member (organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)",
			o.ID, user.id, o.Role, o.CreatedAt)
		return err
	})
	if err != nil {
		return err
	}
	return answerOrganization(w, o)
}

func answerOrganization(w http.ResponseWriter, o *Organization) error {
	return answerJSON(w, 200, map[string]any{"organization": o})
}

func (a *Auth) getOrganization(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needMember(w, r, Member)
	if err != nil {
		return err
	}
	return answerOrganization(w, who.organization)
}

func (a *Auth) postOrganization(w http.ResponseWriter, r *http.Request) error {
	if err := needIDs(r, "organization"); err != nil {
		return err
	}
	typed, err := readNameField(r)
	if err != nil {
		return err
	}
	who, err := a.needMember(w, r, Admin)
	if err != nil {
		return err
	}
	name, err := readName(typed)
	if err != nil {
		return err
	}
	var renamed *Organization
	err = a.change(r.Context(), who, func(ctx context.Context, tx *sql.Tx, o *Organization) error {
		if err := needRank(o.Role); err != nil {
			return err
		}
		o.Name, renamed = *name, o
		_, err := tx.ExecContext(ctx, "UPDATE auth_organization SET name = $1 WHERE id = $2", o.Name, o.ID)
		return err
	})
	if err != nil {
		return err
	}
	return answerOrganization(w, renamed)
}

func (a *Auth) deleteOrganization(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needMember(w, r, Owner)
	if err != nil {
		return err
	}
	if err := who.freshFor(Owner); err != nil {
		return err
	}
	err = a.change(r.Context(), who, func(ctx context.Context, tx *sql.Tx, o *Organization) error {
		if err := needRank(o.Role, Owner); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM auth_organization WHERE id = $1", o.ID)
		return err
	})
	if err != nil {
		return err
	}
	return answerOK(w)
}

func (a *Auth) getMembers(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needMember(w, r, Member)
	if err != nil {
		return err
	}
	rows, err := a.db.QueryContext(r.Context(), `
		SELECT auth_user.id, email, email_confirmed_at IS NOT NULL, name, picture, role, auth_member.created_at
		FROM auth_member JOIN auth_user ON auth_user.id = user_id
		WHERE organization_id = $1 ORDER BY auth_member.created_at, auth_user.id`, who.organization.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	type shown struct {
		ID             string  `json:"id"`
		Email          *string `json:"email"`
		EmailConfirmed bool    `json:"email_confirmed"`
		Name           *string `json:"name"`
		Picture        *string `json:"picture"`
		Role           Role    `json:"role"`
		CreatedAt      int64   `json:"created_at"`
	}
	all := []shown{}
	for rows.Next() {
		var m shown
		if err := rows.Scan(&m.ID, &m.Email, &m.EmailConfirmed, &m.Name, &m.Picture, &m.Role, &m.CreatedAt); err != nil {
			return err
		}
		all = append(all, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]any{"members": all})
}

func (a *Auth) postMember(w http.ResponseWriter, r *http.Request) error {
	if err := needIDs(r, "organization", "user"); err != nil {
		return err
	}
	var body struct {
		Role *string `json:"role"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Role)); err != nil {
		return err
	}
	role, err := readRole(*body.Role)
	if err != nil {
		return err
	}
	who, err := a.needMember(w, r, Admin)
	if err != nil {
		return err
	}
	err = a.change(r.Context(), who, func(ctx context.Context, tx *sql.Tx, o *Organization) error {
		return changeRole(ctx, tx, who, o, r.PathValue("user"), role)
	})
	if err != nil {
		return err
	}
	return answerOK(w)
}

func (a *Auth) deleteMember(w http.ResponseWriter, r *http.Request) error {
	if err := needIDs(r, "organization", "user"); err != nil {
		return err
	}
	who, err := a.needMember(w, r, Member)
	if err != nil {
		return err
	}
	err = a.change(r.Context(), who, func(ctx context.Context, tx *sql.Tx, o *Organization) error {
		return removeMember(ctx, tx, who, o, r.PathValue("user"))
	})
	if err != nil {
		return err
	}
	return answerOK(w)
}

// shownInvitation is one that waits.
type shownInvitation struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Role      Role   `json:"role"`
	InvitedBy string `json:"invited_by"`
	CreatedAt int64  `json:"created_at"`
	ExpiresAt int64  `json:"expires_at"`
}

func (a *Auth) getInvitations(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needMember(w, r, Admin)
	if err != nil {
		return err
	}
	rows, err := a.db.QueryContext(r.Context(), `
		SELECT id, email, role, invited_by, created_at, expires_at FROM auth_invitation
		WHERE organization_id = $1 AND expires_at > $2 ORDER BY created_at DESC, id`, who.organization.ID, now())
	if err != nil {
		return err
	}
	defer rows.Close()
	all := []shownInvitation{}
	for rows.Next() {
		var i shownInvitation
		if err := rows.Scan(&i.ID, &i.Email, &i.Role, &i.InvitedBy, &i.CreatedAt, &i.ExpiresAt); err != nil {
			return err
		}
		all = append(all, i)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]any{"invitations": all})
}

func (a *Auth) postInvitations(w http.ResponseWriter, r *http.Request) error {
	ctx, network := r.Context(), networkOf(a.addressOf(r))
	if err := needIDs(r, "organization"); err != nil {
		return err
	}
	if !a.settings.hasMail() {
		return methodOff()
	}
	var body struct {
		Email *string `json:"email"`
		Role  *string `json:"role"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Email, body.Role)); err != nil {
		return err
	}
	role, err := readRole(*body.Role)
	if err != nil {
		return err
	}
	who, err := a.needMember(w, r, Admin)
	if err != nil {
		return err
	}
	if err := needRank(who.organization.Role, role); err != nil {
		return err
	}
	if err := who.freshFor(role); err != nil {
		return err
	}
	if who.user.isUnproven() {
		// Accounts that nobody proved cost nothing to make, and could send mail to anyone.
		if err := a.askToConfirm(ctx, network, who.user); err != nil {
			return err
		}
		return a.confirmFirst()
	}
	email, ok := readEmail(*body.Email)
	if !ok {
		return invalidEmail()
	}
	if err := a.countInvitation(ctx, who.user.id, network, email); err != nil {
		return err
	}

	token, time := newSecret(), now()
	made := &shownInvitation{newID(), email, role, who.user.id, time, time + 7*day}
	err = a.change(ctx, who, func(ctx context.Context, tx *sql.Tx, o *Organization) error {
		if err := needRank(o.Role, role); err != nil {
			return err
		}
		var there int
		err := tx.QueryRowContext(ctx, `
			SELECT count(*) FROM auth_member JOIN auth_user ON auth_user.id = user_id
			WHERE organization_id = $1 AND email = $2`, o.ID, email).Scan(&there)
		if err != nil {
			return err
		}
		if there > 0 {
			return &refusal{status: 409, code: "already_member", message: "They are a member already."}
		}
		// A new one takes the place of the one before, whose link ends.
		var before Role
		err = tx.QueryRowContext(ctx, "SELECT role FROM auth_invitation WHERE organization_id = $1 AND email = $2 AND expires_at > $3",
			o.ID, email, now()).Scan(&before)
		if err == nil {
			err = needRank(o.Role, before)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM auth_invitation WHERE organization_id = $1 AND email = $2", o.ID, email); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO auth_invitation (id, token_hash, organization_id, email, role, invited_by, created_at, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			made.ID, hashSecret(token), o.ID, made.Email, made.Role, made.InvitedBy, made.CreatedAt, made.ExpiresAt)
		return err
	})
	if err != nil {
		return err
	}
	a.mailInvitation(email, token)
	return answerJSON(w, 200, map[string]any{"invitation": made})
}

func (a *Auth) deleteInvitation(w http.ResponseWriter, r *http.Request) error {
	if err := needIDs(r, "organization", "invitation"); err != nil {
		return err
	}
	who, err := a.needMember(w, r, Admin)
	if err != nil {
		return err
	}
	err = a.change(r.Context(), who, func(ctx context.Context, tx *sql.Tx, o *Organization) error {
		if err := needRank(o.Role); err != nil {
			return err
		}
		var role Role
		err := tx.QueryRowContext(ctx, "DELETE FROM auth_invitation WHERE id = $1 AND organization_id = $2 RETURNING role",
			r.PathValue("invitation"), o.ID).Scan(&role)
		if errors.Is(err, sql.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return err
		}
		return needRank(o.Role, role)
	})
	if err != nil {
		return err
	}
	return answerOK(w)
}

// postInvitation answers what the page behind the link shows. Whoever has the link may see it.
func (a *Auth) postInvitation(w http.ResponseWriter, r *http.Request) error {
	token, err := readTokenField(r)
	if err != nil {
		return err
	}
	found, err := a.findInvitation(r.Context(), token)
	if err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]any{
		"email": found.email, "role": found.role, "organization": map[string]string{"name": found.organization},
	})
}

func (a *Auth) postInvitationFinish(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	token, err := readTokenField(r)
	if err != nil {
		return err
	}
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	o, err := a.accept(ctx, who, token)
	if no, refused := errors.AsType[*refusal](err); refused && no.code == "confirm_email" && who.user.isUnproven() {
		if err := a.askToConfirm(ctx, networkOf(a.addressOf(r)), who.user); err != nil {
			return err
		}
	}
	if err != nil {
		return err
	}
	return answerOrganization(w, o)
}

func needIDs(r *http.Request, names ...string) error {
	for _, name := range names {
		if !isID(r.PathValue(name)) {
			return notFound()
		}
	}
	return nil
}
