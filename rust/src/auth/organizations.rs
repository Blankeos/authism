//! Level 2: who belongs to which organization, and what their role lets them do. Nothing here is touched while
//! `AUTH_ORGANIZATIONS` is off.

use serde_json::{Value, json};
use sqlx::{AnyConnection, AnyPool, FromRow};

use super::{
    Auth,
    db::{Tx, User, now},
    refusal::Refusal,
    secrets,
    sessions::{SignedIn, begin_change},
    visit::Visit,
};

/// From the least to the most. Each may do what the ones before it may.
#[derive(Clone, Copy, PartialEq, PartialOrd)]
pub enum Role {
    Member,
    Admin,
    Owner,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Member => "member",
            Role::Admin => "admin",
            Role::Owner => "owner",
        }
    }
}

impl TryFrom<String> for Role {
    type Error = &'static str;

    fn try_from(name: String) -> Result<Self, &'static str> {
        let role = [Role::Member, Role::Admin, Role::Owner].into_iter().find(|role| role.as_str() == name);
        role.ok_or("not a role")
    }
}

/// An organization, and what the person who asks is in it.
#[derive(FromRow)]
pub struct Membership {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    #[sqlx(try_from = "String")]
    pub role: Role,
}

impl Membership {
    pub fn json(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "role": self.role.as_str(), "created_at": self.created_at })
    }
}

/// An invitation that still works, with the name of the organization.
#[derive(FromRow)]
pub struct Waiting {
    pub organization_id: String,
    pub name: String,
    pub email: String,
    #[sqlx(try_from = "String")]
    pub role: Role,
}

impl Auth {
    /// The check for whatever belongs to an organization, in your own endpoints too: whether they are in it right
    /// now, and at least this. One they are not in looks like one that doesn't exist.
    pub async fn member(&self, person: &SignedIn, id: &str, least: Role) -> Result<Membership, Refusal> {
        if !self.settings.organizations {
            return Err(Refusal::MethodOff);
        }
        let mut db = self.db.pool().acquire().await?;
        let found = membership(&mut db, id, &person.user.id).await?.ok_or(Refusal::NotFound)?;
        if found.role < least { Err(Refusal::NotAllowed) } else { Ok(found) }
    }
}

/// Admins change things, but nothing and nobody with a role above their own.
pub fn may_touch(mine: Role, touched: &[Role]) -> Result<(), Refusal> {
    let may = mine >= Role::Admin && touched.iter().all(|role| *role <= mine);
    if may { Ok(()) } else { Err(Refusal::NotAllowed) }
}

/// What touches an owner can't be undone by the others, so it takes a fresh sign-in.
pub fn fresh_for(person: &SignedIn, touched: &[Role]) -> Result<(), Refusal> {
    if touched.contains(&Role::Owner) && !person.is_fresh() { Err(Refusal::SignInAgain) } else { Ok(()) }
}

/// Starts every change by a member: holds their own row, then the organization's, and only then looks at their
/// role. What was read before may be old by now.
pub async fn begin(visit: &Visit, person: &SignedIn, id: &str) -> Result<(Tx, Membership), Refusal> {
    let (mut tx, user) = begin_change(visit, person).await?;
    hold(&mut tx, id).await?;
    let me = membership(&mut tx, id, &user.id).await?.ok_or(Refusal::NotFound)?;
    Ok((tx, me))
}

/// Changes to one organization wait for each other here. `false`: it is gone.
async fn hold(db: &mut AnyConnection, id: &str) -> Result<bool, sqlx::Error> {
    let held = sqlx::query("UPDATE auth_organization SET updated_at = $1 WHERE id = $2").bind(now()).bind(id);
    Ok(held.execute(db).await?.rows_affected() > 0)
}

pub async fn membership(db: &mut AnyConnection, id: &str, user_id: &str) -> Result<Option<Membership>, sqlx::Error> {
    sqlx::query_as(
        "SELECT auth_organization.id, name, auth_organization.created_at, role
         FROM auth_organization JOIN auth_member ON organization_id = auth_organization.id
         WHERE auth_organization.id = $1 AND user_id = $2",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(db)
    .await
}

pub async fn change_role(
    db: &mut AnyConnection,
    person: &SignedIn,
    me: &Membership,
    user_id: &str,
    role: Role,
) -> Result<(), Refusal> {
    let them = membership(db, &me.id, user_id).await?.ok_or(Refusal::NotFound)?;
    may_touch(me.role, &[them.role, role])?;
    fresh_for(person, &[them.role, role])?;
    sqlx::query("UPDATE auth_member SET role = $1 WHERE organization_id = $2 AND user_id = $3")
        .bind(role.as_str())
        .bind(&me.id)
        .bind(user_id)
        .execute(&mut *db)
        .await?;
    if role < them.role {
        end_invitations(db, &me.id, user_id).await?;
    }
    if them.role == Role::Owner { needs_owner(db, &me.id).await } else { Ok(()) }
}

pub async fn remove(db: &mut AnyConnection, person: &SignedIn, me: &Membership, user_id: &str) -> Result<(), Refusal> {
    let is_leaving = user_id == person.user.id; // anyone may
    if !is_leaving {
        may_touch(me.role, &[])?;
    }
    let them = membership(db, &me.id, user_id).await?.ok_or(Refusal::NotFound)?;
    if !is_leaving {
        may_touch(me.role, &[them.role])?;
    }
    fresh_for(person, &[them.role])?;
    end_invitations(db, &me.id, user_id).await?;
    // One that waits for the address they have now would let them back in.
    sqlx::query(
        "DELETE FROM auth_invitation
         WHERE organization_id = $1 AND email = (SELECT email FROM auth_user WHERE id = $2)",
    )
    .bind(&me.id)
    .bind(user_id)
    .execute(&mut *db)
    .await?;
    leave(db, &me.id, user_id).await
}

/// Before a user is deleted, with their row held: takes them out of each of their organizations.
pub async fn leave_all(db: &mut AnyConnection, user_id: &str) -> Result<(), Refusal> {
    // In one order, so that two people who share two of them don't wait for each other for ever.
    let all: Vec<String> =
        sqlx::query_scalar("SELECT organization_id FROM auth_member WHERE user_id = $1 ORDER BY organization_id")
            .bind(user_id)
            .fetch_all(&mut *db)
            .await?;
    for id in all {
        if hold(db, &id).await? {
            leave(db, &id, user_id).await?;
        }
    }
    Ok(())
}

async fn leave(db: &mut AnyConnection, id: &str, user_id: &str) -> Result<(), Refusal> {
    let role: Option<String> =
        sqlx::query_scalar("DELETE FROM auth_member WHERE organization_id = $1 AND user_id = $2 RETURNING role")
            .bind(id)
            .bind(user_id)
            .fetch_optional(&mut *db)
            .await?;
    // Only when an owner went: one that has lost all of its owners must not keep the others in.
    if role.as_deref() == Some(Role::Owner.as_str()) { needs_owner(db, id).await } else { Ok(()) }
}

/// Ask after taking an owner out. The refusal undoes that.
async fn needs_owner(db: &mut AnyConnection, id: &str) -> Result<(), Refusal> {
    let owner: Option<String> =
        sqlx::query_scalar("SELECT user_id FROM auth_member WHERE organization_id = $1 AND role = 'owner' LIMIT 1")
            .bind(id)
            .fetch_optional(db)
            .await?;
    owner.map(|_| ()).ok_or(Refusal::LastOwner)
}

/// What this member handed out, they may not hand out any more.
async fn end_invitations(db: &mut AnyConnection, id: &str, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_invitation WHERE organization_id = $1 AND invited_by = $2")
        .bind(id)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Everywhere, in the same order as [`leave_all`]. Whoever was in the account may have invited themselves.
pub async fn end_invitations_by(db: &mut AnyConnection, user_id: &str) -> Result<(), sqlx::Error> {
    let all: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT organization_id FROM auth_invitation WHERE invited_by = $1 ORDER BY organization_id",
    )
    .bind(user_id)
    .fetch_all(&mut *db)
    .await?;
    for id in all {
        hold(db, &id).await?;
        end_invitations(db, &id, user_id).await?;
    }
    Ok(())
}

/// Looks at an invitation without using it up.
pub async fn waiting(db: &AnyPool, token: &str) -> Result<Waiting, Refusal> {
    sqlx::query_as(
        "SELECT organization_id, name, email, role
         FROM auth_invitation JOIN auth_organization ON auth_organization.id = organization_id
         WHERE token_hash = $1 AND expires_at > $2",
    )
    .bind(secrets::hash(token))
    .bind(now())
    .fetch_optional(db)
    .await?
    .ok_or(Refusal::InvalidToken)
}

/// Takes someone in. A refusal leaves the invitation to whom it is for.
pub async fn accept(visit: &Visit, person: &SignedIn, token: &str) -> Result<Membership, Refusal> {
    let found = waiting(visit.auth().db.pool(), token).await?;
    let (mut tx, user) = begin_change(visit, person).await?;
    hold(&mut tx, &found.organization_id).await?;
    is_for(&found, &user)?;
    // One statement decides who used it, also when it was taken back a moment ago.
    let role: Option<String> =
        sqlx::query_scalar("DELETE FROM auth_invitation WHERE token_hash = $1 AND expires_at > $2 RETURNING role")
            .bind(secrets::hash(token))
            .bind(now())
            .fetch_optional(&mut *tx)
            .await?;
    let role = role.ok_or(Refusal::InvalidToken)?;
    // Someone who is in already keeps the role they have.
    sqlx::query(
        "INSERT INTO auth_member (organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (organization_id, user_id) DO NOTHING",
    )
    .bind(&found.organization_id)
    .bind(&user.id)
    .bind(role)
    .bind(now())
    .execute(&mut *tx)
    .await?;
    let me = membership(&mut tx, &found.organization_id, &user.id).await?.ok_or(Refusal::InvalidToken)?;
    tx.commit().await?;
    Ok(me)
}

fn is_for(invitation: &Waiting, user: &User) -> Result<(), Refusal> {
    if user.email.as_ref() != Some(&invitation.email) {
        return Err(Refusal::OtherEmail);
    }
    if user.is_unproven() { Err(Refusal::ConfirmEmail) } else { Ok(()) }
}
