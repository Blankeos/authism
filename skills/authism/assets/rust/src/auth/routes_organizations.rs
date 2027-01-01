//! The endpoints of level 2. Which organization is meant is always in the address, never in the session.

use axum::{
    Json,
    extract::{Path, Request, State, rejection::PathRejection},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::FromRow;

use super::{
    Answer, Auth,
    db::now,
    limits, ok,
    organizations::{self, Membership, Role, begin, fresh_for, may_touch},
    refusal::Refusal,
    secrets,
    sessions::{SignedIn, begin_change},
    visit::{Fields, Text, Visit},
    words,
};

const WEEK: i64 = 7 * 24 * 60 * 60;

type Typed<T> = Result<Fields<T>, Refusal>;
type Person = Result<SignedIn, Refusal>;
type InPath<T> = Result<Path<T>, PathRejection>;

/// While `AUTH_ORGANIZATIONS` is off, nothing below looks at its tables: they may not be there.
pub async fn only_when_on(State(auth): State<Auth>, request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let is_here = |start| path.strip_prefix(start).is_some_and(|rest: &str| rest.is_empty() || rest.starts_with('/'));
    if !auth.settings.organizations && ["/auth/organizations", "/auth/invitation"].into_iter().any(is_here) {
        return Refusal::MethodOff.into_response();
    }
    next.run(request).await
}

fn one_id(path: InPath<String>) -> Result<String, Refusal> {
    path.ok().map(|Path(id)| id).filter(|id| words::is_id(id)).ok_or(Refusal::NotFound)
}

fn two_ids(path: InPath<(String, String)>) -> Result<(String, String), Refusal> {
    let ids = path.ok().map(|Path(ids)| ids);
    ids.filter(|(one, other)| words::is_id(one) && words::is_id(other)).ok_or(Refusal::NotFound)
}

fn fields<T: DeserializeOwned>(typed: Typed<T>) -> Result<T, Refusal> {
    typed.map(|Fields(fields)| fields)
}

fn role(typed: Text) -> Result<Role, Refusal> {
    Role::try_from(typed.0).map_err(|_| Refusal::InvalidRequest)
}

fn shown(organization: &Membership) -> Json<Value> {
    Json(json!({ "organization": organization.json() }))
}

pub async fn list(person: SignedIn, visit: Visit) -> Answer {
    let all: Vec<Membership> = sqlx::query_as(
        "SELECT auth_organization.id, name, auth_organization.created_at, role
         FROM auth_organization JOIN auth_member ON organization_id = auth_organization.id
         WHERE user_id = $1 ORDER BY auth_organization.created_at, auth_organization.id",
    )
    .bind(&person.user.id)
    .fetch_all(visit.auth().db.pool())
    .await?;
    Ok(Json(json!({ "organizations": all.iter().map(Membership::json).collect::<Vec<_>>() })))
}

#[derive(Deserialize)]
pub struct Name {
    name: Text,
}

impl Name {
    fn checked(&self) -> Result<String, Refusal> {
        words::name(Some(&self.name.0))?.ok_or(Refusal::InvalidRequest)
    }
}

pub async fn create(Fields(typed): Fields<Name>, person: SignedIn, visit: Visit) -> Answer {
    let auth = visit.auth();
    let name = typed.checked()?;
    limits::count_organization(auth.db.pool(), &person.user.id).await?;
    let made = Membership { id: secrets::new_id(), name, created_at: now(), role: Role::Owner };
    // Their row first: deleting the account at this moment would leave an organization that nobody owns.
    let (mut tx, user) = begin_change(&visit, &person).await?;
    sqlx::query("INSERT INTO auth_organization (id, name, created_at, updated_at) VALUES ($1, $2, $3, $3)")
        .bind(&made.id)
        .bind(&made.name)
        .bind(made.created_at)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO auth_member (organization_id, user_id, role, created_at) VALUES ($1, $2, $3, $4)")
        .bind(&made.id)
        .bind(&user.id)
        .bind(made.role.as_str())
        .bind(made.created_at)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(shown(&made))
}

pub async fn look(id: InPath<String>, person: Person, visit: Visit) -> Answer {
    let id = one_id(id)?;
    Ok(shown(&visit.auth().member(&person?, &id, Role::Member).await?))
}

pub async fn rename(id: InPath<String>, typed: Typed<Name>, person: Person, visit: Visit) -> Answer {
    let (id, typed, person) = (one_id(id)?, fields(typed)?, person?);
    visit.auth().member(&person, &id, Role::Admin).await?;
    let name = typed.checked()?;
    let (mut tx, me) = begin(&visit, &person, &id).await?;
    may_touch(me.role, &[])?;
    sqlx::query("UPDATE auth_organization SET name = $1 WHERE id = $2").bind(&name).bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(shown(&Membership { name, ..me }))
}

pub async fn delete(id: InPath<String>, person: Person, visit: Visit) -> Answer {
    let (id, person) = (one_id(id)?, person?);
    visit.auth().member(&person, &id, Role::Owner).await?;
    fresh_for(&person, &[Role::Owner])?;
    let (mut tx, me) = begin(&visit, &person, &id).await?;
    may_touch(me.role, &[Role::Owner])?;
    // Its members and invitations go with it: ON DELETE CASCADE.
    sqlx::query("DELETE FROM auth_organization WHERE id = $1").bind(&id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(ok())
}

#[derive(FromRow)]
struct Member {
    id: String,
    email: Option<String>,
    email_confirmed_at: Option<i64>,
    name: Option<String>,
    picture: Option<String>,
    role: String,
    created_at: i64,
}

pub async fn members(id: InPath<String>, person: Person, visit: Visit) -> Answer {
    let auth = visit.auth();
    let id = one_id(id)?;
    let organization = auth.member(&person?, &id, Role::Member).await?;
    let all: Vec<Member> = sqlx::query_as(
        "SELECT auth_user.id, email, email_confirmed_at, name, picture, role, auth_member.created_at
         FROM auth_member JOIN auth_user ON auth_user.id = user_id
         WHERE organization_id = $1 ORDER BY auth_member.created_at, auth_user.id",
    )
    .bind(&organization.id)
    .fetch_all(auth.db.pool())
    .await?;
    let all: Vec<_> = all
        .iter()
        .map(|one| {
            json!({
                "id": one.id,
                "email": one.email,
                "email_confirmed": one.email_confirmed_at.is_some(),
                "name": one.name,
                "picture": one.picture,
                "role": one.role,
                "created_at": one.created_at,
            })
        })
        .collect();
    Ok(Json(json!({ "members": all })))
}

#[derive(Deserialize)]
pub struct NewRole {
    role: Text,
}

pub async fn change_role(ids: InPath<(String, String)>, typed: Typed<NewRole>, person: Person, visit: Visit) -> Answer {
    let ((id, user_id), role) = (two_ids(ids)?, role(fields(typed)?.role)?);
    let person = person?;
    visit.auth().member(&person, &id, Role::Admin).await?;
    let (mut tx, me) = begin(&visit, &person, &id).await?;
    organizations::change_role(&mut tx, &person, &me, &user_id, role).await?;
    tx.commit().await?;
    Ok(ok())
}

pub async fn remove(ids: InPath<(String, String)>, person: Person, visit: Visit) -> Answer {
    let ((id, user_id), person) = (two_ids(ids)?, person?);
    visit.auth().member(&person, &id, Role::Member).await?;
    let (mut tx, me) = begin(&visit, &person, &id).await?;
    organizations::remove(&mut tx, &person, &me, &user_id).await?;
    tx.commit().await?;
    Ok(ok())
}

#[derive(FromRow)]
struct Invitation {
    id: String,
    email: String,
    role: String,
    invited_by: String,
    created_at: i64,
    expires_at: i64,
}

impl Invitation {
    fn json(&self) -> Value {
        json!({
            "id": self.id,
            "email": self.email,
            "role": self.role,
            "invited_by": self.invited_by,
            "created_at": self.created_at,
            "expires_at": self.expires_at,
        })
    }
}

pub async fn invitations(id: InPath<String>, person: Person, visit: Visit) -> Answer {
    let auth = visit.auth();
    let id = one_id(id)?;
    let organization = auth.member(&person?, &id, Role::Admin).await?;
    let all: Vec<Invitation> = sqlx::query_as(
        "SELECT id, email, role, invited_by, created_at, expires_at FROM auth_invitation
         WHERE organization_id = $1 AND expires_at > $2 ORDER BY created_at DESC, id",
    )
    .bind(&organization.id)
    .bind(now())
    .fetch_all(auth.db.pool())
    .await?;
    Ok(Json(json!({ "invitations": all.iter().map(Invitation::json).collect::<Vec<_>>() })))
}

#[derive(Deserialize)]
pub struct Invite {
    email: Text,
    role: Text,
}

pub async fn invite(id: InPath<String>, typed: Typed<Invite>, person: Person, visit: Visit) -> Answer {
    let auth = visit.auth();
    let id = one_id(id)?;
    auth.need_mail()?;
    let typed = fields(typed)?;
    let role = role(typed.role)?;
    let person = person?;
    let me = auth.member(&person, &id, Role::Admin).await?;
    may_touch(me.role, &[role])?;
    fresh_for(&person, &[role])?;
    if let (true, Some(own)) = (person.user.is_unproven(), &person.user.email) {
        // Accounts that nobody proved cost nothing to make, and could send mail to anyone.
        auth.mail_confirm(&visit.address(), own, person.user.id.clone()).await;
        return Err(Refusal::ConfirmEmail);
    }
    let email = words::email(&typed.email.0).ok_or(Refusal::InvalidEmail)?;
    limits::count_invitation(auth.db.pool(), &person.user.id, &visit.address(), &email).await?;

    let (mut tx, me) = begin(&visit, &person, &id).await?;
    may_touch(me.role, &[role])?;
    let member: Option<String> = sqlx::query_scalar(
        "SELECT user_id FROM auth_member JOIN auth_user ON auth_user.id = user_id
         WHERE organization_id = $1 AND email = $2",
    )
    .bind(&id)
    .bind(&email)
    .fetch_optional(&mut *tx)
    .await?;
    if member.is_some() {
        return Err(Refusal::AlreadyMember);
    }
    // A new one takes the place of the one before, whose link ends. Not of a live one above their own role.
    let before: Option<(String, i64)> = sqlx::query_as(
        "DELETE FROM auth_invitation WHERE organization_id = $1 AND email = $2 RETURNING role, expires_at",
    )
    .bind(&id)
    .bind(&email)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((before, _)) = before.filter(|(_, expires_at)| *expires_at > now()) {
        may_touch(me.role, &[Role::try_from(before).map_err(|why| Refusal::Internal(why.into()))?])?;
    }
    let token = secrets::new_secret();
    let made = Invitation {
        id: secrets::new_id(),
        email,
        role: role.as_str().to_owned(),
        invited_by: person.user.id,
        created_at: now(),
        expires_at: now() + WEEK,
    };
    sqlx::query(
        "INSERT INTO auth_invitation
           (id, token_hash, organization_id, email, role, invited_by, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(&made.id)
    .bind(secrets::hash(&token))
    .bind(&id)
    .bind(&made.email)
    .bind(&made.role)
    .bind(&made.invited_by)
    .bind(made.created_at)
    .bind(made.expires_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    auth.mail_invitation(made.email.clone(), token);
    Ok(Json(json!({ "invitation": made.json() })))
}

pub async fn take_back(ids: InPath<(String, String)>, person: Person, visit: Visit) -> Answer {
    let ((id, invitation_id), person) = (two_ids(ids)?, person?);
    visit.auth().member(&person, &id, Role::Admin).await?;
    let (mut tx, me) = begin(&visit, &person, &id).await?;
    may_touch(me.role, &[])?;
    let gone: Option<String> =
        sqlx::query_scalar("DELETE FROM auth_invitation WHERE id = $1 AND organization_id = $2 RETURNING role")
            .bind(&invitation_id)
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    let gone = Role::try_from(gone.ok_or(Refusal::NotFound)?).map_err(|why| Refusal::Internal(why.into()))?;
    may_touch(me.role, &[gone])?;
    tx.commit().await?;
    Ok(ok())
}

#[derive(Deserialize)]
pub struct Token {
    token: Text,
}

/// For the page the link opens. Whoever has the link may see it.
pub async fn look_at_invitation(Fields(typed): Fields<Token>, visit: Visit) -> Answer {
    let found = organizations::waiting(visit.auth().db.pool(), &typed.token.0).await?;
    let organization = json!({ "name": found.name });
    Ok(Json(json!({ "email": found.email, "role": found.role.as_str(), "organization": organization })))
}

pub async fn accept(Fields(typed): Fields<Token>, person: SignedIn, visit: Visit) -> Answer {
    let accepted = organizations::accept(&visit, &person, &typed.token.0).await;
    if let (Err(Refusal::ConfirmEmail), Some(email)) = (&accepted, &person.user.email) {
        visit.auth().mail_confirm(&visit.address(), email, person.user.id).await;
        visit.auth().need_mail().map_err(|_| Refusal::ConfirmEmailWithoutMail)?;
    }
    Ok(shown(&accepted?))
}
