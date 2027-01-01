package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
)

// Level 2: who belongs to which organization, and what their role lets them do. Every change takes rows in
// one order: the user who asks, then the organization, and only then does it read anyone's role.

// Role is what someone may do in an organization. Each may do what the ones before it may.
type Role string

const (
	Member Role = "member"
	Admin  Role = "admin"
	Owner  Role = "owner"
)

func (role Role) rank() int { return slices.Index([]Role{Member, Admin, Owner}, role) }

func readRole(typed string) (Role, error) {
	if role := Role(typed); role.rank() >= 0 {
		return role, nil
	}
	return "", &refusal{status: 400, code: "invalid_request", message: "A role is owner, admin or member."}
}

func notAllowed() error {
	return &refusal{status: 403, code: "not_allowed", message: "Your role doesn't let you do this."}
}
func lastOwner() error {
	return &refusal{status: 409, code: "last_owner", message: "An organization needs an owner. Make someone else one first, or delete the organization."}
}
func invalidInvitation() error {
	return &refusal{status: 400, code: "invalid_token", message: "This invitation is old, was used, or was taken back. Ask for a new one."}
}

// Organization is what the endpoints answer. Role is yours.
type Organization struct {
	ID        string `json:"id"`
	Name      string `json:"name"` // what someone typed: escape it
	Role      Role   `json:"role"`
	CreatedAt int64  `json:"created_at"`
}

// member is someone signed in, and the organization that the request is about.
type member struct {
	*signedIn
	organization *Organization
}

// needMember is the check for everything that belongs to an organization. One that you are not in looks
// like one that doesn't exist.
func (a *Auth) needMember(w http.ResponseWriter, r *http.Request, least Role) (*member, error) {
	id := r.PathValue("organization")
	if !isID(id) {
		return nil, notFound()
	}
	who, err := a.needUser(w, r)
	if err != nil {
		return nil, err
	}
	var o Organization
	found, err := orNone(&o, a.db.QueryRowContext(r.Context(), `
		SELECT auth_organization.id, name, role, auth_organization.created_at
		FROM auth_organization JOIN auth_member ON organization_id = auth_organization.id
		WHERE auth_organization.id = $1 AND user_id = $2`, id, who.user.id).Scan(&o.ID, &o.Name, &o.Role, &o.CreatedAt))
	if err != nil {
		return nil, err
	}
	if found == nil {
		return nil, notFound()
	}
	if o.Role.rank() < least.rank() {
		return nil, notAllowed()
	}
	return &member{who, found}, nil
}

// needRank is for what admins do. Nobody touches a role above their own, or hands one out.
func needRank(mine Role, touched ...Role) error {
	above := func(role Role) bool { return role.rank() > mine.rank() }
	if mine.rank() < Admin.rank() || slices.ContainsFunc(touched, above) {
		return notAllowed()
	}
	return nil
}

// freshFor asks for a fresh sign-in when an owner is made or touched: the others couldn't undo that.
func (s *signedIn) freshFor(touched ...Role) error {
	if slices.Contains(touched, Owner) && !s.isFresh() {
		return signInAgain()
	}
	return nil
}

// holdOrganization makes changes to one organization wait for each other. It returns nil when there is none.
func holdOrganization(ctx context.Context, tx *sql.Tx, id string) (*Organization, error) {
	var o Organization
	return orNone(&o, tx.QueryRowContext(ctx,
		"UPDATE auth_organization SET updated_at = $1 WHERE id = $2 RETURNING id, name, created_at", now(), id).
		Scan(&o.ID, &o.Name, &o.CreatedAt))
}

// roleOf is "" for someone who is not in it.
func roleOf(ctx context.Context, tx *sql.Tx, organizationID, userID string) (Role, error) {
	var role Role
	err := tx.QueryRowContext(ctx, "SELECT role FROM auth_member WHERE organization_id = $1 AND user_id = $2",
		organizationID, userID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return role, err
}

// change is how a member changes an organization. Their role is the one they have now, not the one they had
// when the request came.
func (a *Auth) change(ctx context.Context, who *member, work func(ctx context.Context, tx *sql.Tx, o *Organization) error) error {
	return a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := hold(ctx, tx, who.signedIn); err != nil {
			return err
		}
		o, err := holdOrganization(ctx, tx, who.organization.ID)
		if err != nil {
			return err
		}
		if o == nil {
			return notFound()
		}
		if o.Role, err = roleOf(ctx, tx, o.ID, who.user.id); err != nil {
			return err
		}
		if o.Role == "" {
			return notFound()
		}
		return work(ctx, tx, o)
	})
}

// needOwner follows a change that took an owner out, and undoes it when none is left.
func needOwner(ctx context.Context, tx *sql.Tx, organizationID string) error {
	var owners int
	err := tx.QueryRowContext(ctx, "SELECT count(*) FROM auth_member WHERE organization_id = $1 AND role = $2",
		organizationID, Owner).Scan(&owners)
	if err == nil && owners == 0 {
		return lastOwner()
	}
	return err
}

// endInvitationsOf ends what someone sent: what they were allowed to hand out, they may not be any more.
func endInvitationsOf(ctx context.Context, tx *sql.Tx, organizationID, userID string) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM auth_invitation WHERE organization_id = $1 AND invited_by = $2", organizationID, userID)
	return err
}

// endInvitationsBy ends all that a user sent. Whoever was in the account may have invited themselves.
func endInvitationsBy(ctx context.Context, tx *sql.Tx, userID string) error {
	return eachOrganization(ctx, tx, "SELECT DISTINCT organization_id FROM auth_invitation WHERE invited_by = $1 ORDER BY organization_id", userID,
		func(id string) error { return endInvitationsOf(ctx, tx, id, userID) })
}

// leaveAll goes before deleting a user, with their row held: nobody can add them to another one meanwhile.
func leaveAll(ctx context.Context, tx *sql.Tx, userID string) error {
	return eachOrganization(ctx, tx, "SELECT organization_id FROM auth_member WHERE user_id = $1 ORDER BY organization_id", userID,
		func(id string) error {
			role, err := roleOf(ctx, tx, id, userID)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM auth_member WHERE organization_id = $1 AND user_id = $2", id, userID); err != nil {
				return err
			}
			if role != Owner {
				return nil
			}
			return needOwner(ctx, tx, id)
		})
}

// eachOrganization holds them in the order of their ids. In any other, two people who share two of them
// could wait for each other forever.
func eachOrganization(ctx context.Context, tx *sql.Tx, query, userID string, work func(id string) error) error {
	rows, err := tx.QueryContext(ctx, query, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if o, err := holdOrganization(ctx, tx, id); err != nil {
			return err
		} else if o == nil { // deleted meanwhile
			continue
		}
		if err := work(id); err != nil {
			return err
		}
	}
	return nil
}

func changeRole(ctx context.Context, tx *sql.Tx, who *member, o *Organization, userID string, role Role) error {
	had, err := roleOf(ctx, tx, o.ID, userID)
	if err != nil {
		return err
	}
	if had == "" {
		return notFound()
	}
	if err := needRank(o.Role, had, role); err != nil {
		return err
	}
	if err := who.freshFor(had, role); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE auth_member SET role = $1 WHERE organization_id = $2 AND user_id = $3", role, o.ID, userID); err != nil {
		return err
	}
	if role.rank() < had.rank() {
		if err := endInvitationsOf(ctx, tx, o.ID, userID); err != nil {
			return err
		}
	}
	if had != Owner {
		return nil
	}
	return needOwner(ctx, tx, o.ID)
}

func removeMember(ctx context.Context, tx *sql.Tx, who *member, o *Organization, userID string) error {
	had, err := roleOf(ctx, tx, o.ID, userID)
	if err != nil {
		return err
	}
	if had == "" {
		return notFound()
	}
	if userID != who.user.id { // anyone may leave
		if err := needRank(o.Role, had); err != nil {
			return err
		}
	}
	if err := who.freshFor(had); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM auth_member WHERE organization_id = $1 AND user_id = $2", o.ID, userID); err != nil {
		return err
	}
	if err := endInvitationsOf(ctx, tx, o.ID, userID); err != nil {
		return err
	}
	// One that waits for the address they have now would let them back in.
	_, err = tx.ExecContext(ctx, `
		DELETE FROM auth_invitation WHERE organization_id = $1 AND email = (SELECT email FROM auth_user WHERE id = $2)`, o.ID, userID)
	if err != nil {
		return err
	}
	if had != Owner {
		return nil
	}
	return needOwner(ctx, tx, o.ID)
}

// accept takes someone in. Refusing leaves the invitation to whom it is for.
func (a *Auth) accept(ctx context.Context, who *signedIn, token string) (o *Organization, err error) {
	found, err := a.findInvitation(ctx, token)
	if err != nil {
		return nil, err
	}
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		user, err := hold(ctx, tx, who)
		if err != nil {
			return err
		}
		if o, err = holdOrganization(ctx, tx, found.organizationID); err != nil {
			return err
		}
		if user.email != found.email {
			return &refusal{status: 403, code: "other_email", message: "This invitation is for another email address. Sign in with that one."}
		}
		if user.isUnproven() {
			return a.confirmFirst()
		}
		var role Role
		err = tx.QueryRowContext(ctx, "DELETE FROM auth_invitation WHERE token_hash = $1 AND expires_at > $2 RETURNING role",
			hashSecret(token), now()).Scan(&role)
		if o == nil || errors.Is(err, sql.ErrNoRows) {
			return invalidInvitation()
		}
		if err != nil {
			return err
		}
		// Someone who is in already keeps the role they have.
		_, err = tx.ExecContext(ctx, `
			INSERT INTO auth_member (organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)
			ON CONFLICT (organization_id, user_id) DO NOTHING`, o.ID, user.id, role, now())
		if err != nil {
			return err
		}
		o.Role, err = roleOf(ctx, tx, o.ID, user.id)
		return err
	})
	return o, err
}

type invitation struct {
	organizationID, organization, email string
	role                                Role
}

// findInvitation looks without using it up.
func (a *Auth) findInvitation(ctx context.Context, token string) (*invitation, error) {
	var i invitation
	found, err := orNone(&i, a.db.QueryRowContext(ctx, `
		SELECT organization_id, name, email, role
		FROM auth_invitation JOIN auth_organization ON auth_organization.id = organization_id
		WHERE token_hash = $1 AND expires_at > $2`, hashSecret(token), now()).Scan(&i.organizationID, &i.organization, &i.email, &i.role))
	if err == nil && found == nil {
		return nil, invalidInvitation()
	}
	return found, err
}
