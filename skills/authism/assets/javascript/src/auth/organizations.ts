// Level 2: who belongs to which organization, and what their role lets them do.
import { type Role, type Tables, type Tx, db, now } from "./db"
import { type Ctx, Refusal } from "./http"
import { hashSecret } from "./secrets"
import { type Current, holdUser, mustBeFresh, needUser } from "./sessions"

type Organization = Tables["auth_organization"]

/** From the least to the most. Each may do what the ones before it may. */
const ROLES: Role[] = ["member", "admin", "owner"]
/** A slip such as "Owner" must stop here: ranked below everyone, it would let every member in. */
function rank(role: Role) {
  const at = ROLES.indexOf(role)
  if (at < 0) throw new Error(`There is no role "${role}". There are: ${ROLES.join(", ")}`)
  return at
}

export function needRole(typed: string): Role {
  const role = ROLES.find((one) => one === typed)
  if (!role) throw new Refusal(400, "invalid_request", "A role is owner, admin or member.")
  return role
}

export const notFound = () => new Refusal(404, "not_found", "There is nothing here.")
const notAllowed = () => new Refusal(403, "not_allowed", "Your role doesn't let you do this.")
const lastOwner = () => new Refusal(409, "last_owner", "An organization needs an owner. Make someone else one first, or delete the organization.")

const findMember = (on: Tx | typeof db, organizationId: string, userId: string) =>
  on.selectFrom("auth_member").selectAll().where("organization_id", "=", organizationId).where("user_id", "=", userId).executeTakeFirst()

/**
 * The check for everything that belongs to an organization, in your own endpoints too: signed in, and a member
 * right now. The request names the organization. One you are not in looks like one that doesn't exist.
 */
export async function needMember(c: Ctx, organizationId: string, least: Role = "member") {
  const needed = rank(least)
  const current = await needUser(c)
  const organization = await db
    .selectFrom("auth_organization").selectAll("auth_organization")
    .innerJoin("auth_member", "auth_member.organization_id", "auth_organization.id").select("auth_member.role")
    .where("auth_organization.id", "=", organizationId).where("auth_member.user_id", "=", current.user.id)
    .executeTakeFirst()
  if (!organization) throw notFound()
  if (rank(organization.role) < needed) throw notAllowed()
  return { ...current, organization, role: organization.role }
}

/** Members see an organization, admins change it, and only owners touch what is an owner's. */
export function needRank(mine: Role, ...touched: Role[]) {
  if (rank(mine) < rank("admin") || touched.some((role) => rank(role) > rank(mine))) throw notAllowed()
}

/** Changes to one organization wait for each other here. After it, nothing read before still counts. */
const holdOrganization = (tx: Tx, id: string) =>
  tx.updateTable("auth_organization").set({ updated_at: now() }).where("id", "=", id).returningAll().executeTakeFirst()

/** Every change by a member: holds their own row, then the organization's, and only then looks at their role. */
export function change<T>(current: Current, organizationId: string, work: (tx: Tx, role: Role, organization: Organization) => Promise<T>) {
  return db.transaction().execute(async (tx) => {
    await holdUser(tx, current)
    const organization = await holdOrganization(tx, organizationId)
    const me = organization && (await findMember(tx, organizationId, current.user.id))
    if (!me) throw notFound()
    return work(tx, me.role, organization)
  })
}

/** Making an owner, or touching one, can't be undone by the others: like every big change, it takes a fresh sign-in. */
export function freshFor(current: Current, ...touched: Role[]) {
  if (touched.includes("owner")) mustBeFresh(current)
}

/** Call it after a change that took an owner out: it undoes the change when none is left. */
async function needOwner(tx: Tx, organizationId: string) {
  const owner = await tx.selectFrom("auth_member").select("user_id").where("organization_id", "=", organizationId).where("role", "=", "owner").executeTakeFirst()
  if (!owner) throw lastOwner()
}

/** What they were allowed to hand out, they may not be any more. */
const endInvitationsOf = (tx: Tx, organizationId: string, userId: string) =>
  tx.deleteFrom("auth_invitation").where("organization_id", "=", organizationId).where("invited_by", "=", userId).execute()

/** All that this user sent, in one order as in leaveAll. Whoever was in the account may have invited themselves. */
export async function endInvitationsBy(tx: Tx, userId: string) {
  const all = await tx.selectFrom("auth_invitation").select("organization_id").distinct().where("invited_by", "=", userId).orderBy("organization_id").execute()
  for (const { organization_id } of all) {
    await holdOrganization(tx, organization_id)
    await endInvitationsOf(tx, organization_id, userId)
  }
}

export async function changeRole(tx: Tx, current: Current, mine: Role, organizationId: string, userId: string, role: Role) {
  const them = await findMember(tx, organizationId, userId)
  if (!them) throw notFound()
  needRank(mine, them.role, role)
  freshFor(current, them.role, role)
  await tx.updateTable("auth_member").set({ role }).where("organization_id", "=", organizationId).where("user_id", "=", userId).execute()
  if (rank(role) < rank(them.role)) await endInvitationsOf(tx, organizationId, userId)
  if (them.role === "owner") await needOwner(tx, organizationId)
}

export async function removeMember(tx: Tx, current: Current, mine: Role, organizationId: string, userId: string) {
  const them = await findMember(tx, organizationId, userId)
  if (!them) throw notFound()
  if (userId !== current.user.id) needRank(mine, them.role) // Anyone may leave.
  freshFor(current, them.role)
  await tx.deleteFrom("auth_member").where("organization_id", "=", organizationId).where("user_id", "=", userId).execute()
  await endInvitationsOf(tx, organizationId, userId)
  // One that waits for the address they have now would let them back in.
  const user = await tx.selectFrom("auth_user").select("email").where("id", "=", userId).executeTakeFirst()
  if (user?.email) await tx.deleteFrom("auth_invitation").where("organization_id", "=", organizationId).where("email", "=", user.email).execute()
  if (them.role === "owner") await needOwner(tx, organizationId)
}

/** Before a user is deleted, with their row held: nobody can add them to another one meanwhile. */
export async function leaveAll(tx: Tx, userId: string) {
  // In one order, so that two people who share two organizations don't wait for each other forever.
  const all = await tx.selectFrom("auth_member").select("organization_id").where("user_id", "=", userId).orderBy("organization_id").execute()
  for (const { organization_id } of all) {
    if (!(await holdOrganization(tx, organization_id))) continue
    const left = await tx.deleteFrom("auth_member").where("organization_id", "=", organization_id).where("user_id", "=", userId).returning("role").executeTakeFirst()
    if (left?.role === "owner") await needOwner(tx, organization_id)
  }
}

export const invalidInvitation = () => new Refusal(400, "invalid_token", "This invitation is old, was used, or was taken back. Ask for a new one.")

/** Looks without using it up. Null when there is none. */
export const findInvitation = (token: string) =>
  db.selectFrom("auth_invitation").selectAll("auth_invitation")
    .innerJoin("auth_organization", "auth_organization.id", "auth_invitation.organization_id").select("auth_organization.name")
    .where("token_hash", "=", hashSecret(token)).where("expires_at", ">", now())
    .executeTakeFirst()

export async function accept(current: Current, token: string) {
  const found = await findInvitation(token)
  if (!found) throw invalidInvitation()
  return db.transaction().execute(async (tx) => {
    const user = await holdUser(tx, current)
    const organization = await holdOrganization(tx, found.organization_id)
    // The address as it is now that we hold the row. Refusing leaves the invitation to whom it is for.
    if (user.email !== found.email) throw new Refusal(403, "other_email", "This invitation is for another email address. Sign in with that one.")
    if (user.email_confirmed_at === null) throw new Refusal(403, "confirm_email", "Confirm your email first. We sent you a link.")
    const invitation = await tx
      .deleteFrom("auth_invitation").where("token_hash", "=", hashSecret(token)).where("expires_at", ">", now()).returningAll()
      .executeTakeFirst()
    if (!organization || !invitation) throw invalidInvitation()
    // Someone who is in already keeps the role they have.
    await tx.insertInto("auth_member")
      .values({ organization_id: organization.id, user_id: user.id, role: invitation.role, created_at: now() })
      .onConflict((clash) => clash.columns(["organization_id", "user_id"]).doNothing())
      .execute()
    return { organization, role: (await findMember(tx, organization.id, user.id))!.role }
  })
}
