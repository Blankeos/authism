// The endpoints of level 2. Which organization is meant is always in the address, never in the session.
import { Hono } from "hono"
import { type Role, type Tables, db, now } from "./db"
import { type Ctx, type Env, Refusal, readFields } from "./http"
import { countInvitation, countOrganization } from "./limits"
import { mailInvitation } from "./mail"
import { accept, change, changeRole, findInvitation, invalidInvitation, needMember, needRank, needRole, notFound, removeMember } from "./organizations"
import { askToConfirm, needMail } from "./routes-email"
import { hashSecret, newId, newSecret } from "./secrets"
import { holdUser, isUnproven, needFreshUser, needUser } from "./sessions"
import { settings } from "./settings"
import { needEmail, needName } from "./words"

export const organizationRoutes = new Hono<Env>()

const WEEK = 7 * 86400

const off = async (_: Ctx, next: () => Promise<void>) => {
  if (!settings.organizations) throw new Refusal(404, "method_off", "Organizations are not set up here.")
  await next()
}
organizationRoutes.use("/organizations", off)
organizationRoutes.use("/organizations/*", off)
organizationRoutes.use("/invitation", off)
organizationRoutes.use("/invitation/*", off)

function idIn(c: Ctx, name: string) {
  const id = c.req.param(name) ?? ""
  if (!/^[a-z0-9]{1,64}$/.test(id)) throw notFound()
  return id
}

const show = ({ id, name, created_at }: Tables["auth_organization"], role: Role) => ({ id, name, role, created_at })
const showInvitation = ({ id, email, role, invited_by, created_at, expires_at }: Omit<Tables["auth_invitation"], "token_hash" | "organization_id">) =>
  ({ id, email, role, invited_by, created_at, expires_at })
const goodName = (typed: string) => needName(typed)!

/** Making an owner, or touching one, can't be undone by the others: like every big change, it takes a fresh sign-in. */
const needUserFor = (c: Ctx, ...touched: (Role | undefined)[]) => (touched.includes("owner") ? needFreshUser(c) : needUser(c))

organizationRoutes.get("/organizations", async (c) => {
  const { user } = await needUser(c)
  const rows = await db
    .selectFrom("auth_member").innerJoin("auth_organization", "auth_organization.id", "auth_member.organization_id")
    .selectAll("auth_organization").select("auth_member.role")
    .where("auth_member.user_id", "=", user.id).orderBy("auth_organization.created_at").orderBy("auth_organization.id")
    .execute()
  return c.json({ organizations: rows.map((row) => show(row, row.role)) })
})

organizationRoutes.post("/organizations", async (c) => {
  const name = goodName(readFields(c, "name").name)
  const current = await needUser(c)
  await countOrganization(current.user.id)
  const time = now()
  const organization = { id: newId(), name, created_at: time, updated_at: time }
  await db.transaction().execute(async (tx) => {
    // Their row first: deleting the account at this moment would leave an organization that nobody owns.
    const user = await holdUser(tx, current)
    await tx.insertInto("auth_organization").values(organization).execute()
    await tx.insertInto("auth_member").values({ organization_id: organization.id, user_id: user.id, role: "owner", created_at: time }).execute()
  })
  return c.json({ organization: show(organization, "owner") })
})

organizationRoutes.get("/organizations/:id", async (c) => {
  const { organization, role } = await needMember(c, idIn(c, "id"))
  return c.json({ organization: show(organization, role) })
})

organizationRoutes.post("/organizations/:id", async (c) => {
  const id = idIn(c, "id")
  const name = goodName(readFields(c, "name").name)
  const organization = await change(await needUser(c), id, async (tx, role, organization) => {
    needRank(role)
    await tx.updateTable("auth_organization").set({ name }).where("id", "=", id).execute()
    return show({ ...organization, name }, role)
  })
  return c.json({ organization })
})

organizationRoutes.delete("/organizations/:id", async (c) => {
  const id = idIn(c, "id")
  await change(await needFreshUser(c), id, async (tx, role) => {
    needRank(role, "owner")
    await tx.deleteFrom("auth_organization").where("id", "=", id).execute()
  })
  return c.json({ ok: true })
})

organizationRoutes.get("/organizations/:id/members", async (c) => {
  const { organization } = await needMember(c, idIn(c, "id"))
  const rows = await db
    .selectFrom("auth_member").innerJoin("auth_user", "auth_user.id", "auth_member.user_id")
    .select(["auth_user.id", "email", "email_confirmed_at", "name", "picture", "role", "auth_member.created_at"])
    .where("organization_id", "=", organization.id).orderBy("auth_member.created_at").orderBy("auth_user.id")
    .execute()
  return c.json({ members: rows.map(({ email_confirmed_at, ...row }) => ({ ...row, email_confirmed: email_confirmed_at !== null })) })
})

/** The role of this member before the change: only to know whether it takes a fresh sign-in. It is read again later. */
const roleOf = async (organizationId: string, userId: string) =>
  (await db.selectFrom("auth_member").select("role").where("organization_id", "=", organizationId).where("user_id", "=", userId).executeTakeFirst())?.role

organizationRoutes.post("/organizations/:id/members/:user", async (c) => {
  const [id, userId] = [idIn(c, "id"), idIn(c, "user")]
  const role = needRole(readFields(c, "role").role)
  await needMember(c, id)
  const current = await needUserFor(c, role, await roleOf(id, userId))
  await change(current, id, (tx, mine) => changeRole(tx, mine, id, userId, role))
  return c.json({ ok: true })
})

organizationRoutes.delete("/organizations/:id/members/:user", async (c) => {
  const [id, userId] = [idIn(c, "id"), idIn(c, "user")]
  await needMember(c, id)
  const current = await needUserFor(c, await roleOf(id, userId))
  await change(current, id, (tx, mine) => removeMember(tx, mine, id, userId, current.user.id))
  return c.json({ ok: true })
})

organizationRoutes.get("/organizations/:id/invitations", async (c) => {
  const { organization } = await needMember(c, idIn(c, "id"), "admin")
  const rows = await db
    .selectFrom("auth_invitation").selectAll()
    .where("organization_id", "=", organization.id).where("expires_at", ">", now()).orderBy("created_at", "desc").orderBy("id")
    .execute()
  return c.json({ invitations: rows.map(showInvitation) })
})

organizationRoutes.post("/organizations/:id/invitations", async (c) => {
  const id = idIn(c, "id")
  const fields = readFields(c, "email", "role")
  const [email, role] = [needEmail(fields.email), needRole(fields.role)]
  needMail()
  const { role: before } = await needMember(c, id, "admin")
  needRank(before, role)
  const current = await needUserFor(c, role)
  await countInvitation(current.user.id, id, email)
  const token = newSecret()
  const time = now()
  const invitation = await change(current, id, async (tx, mine) => {
    needRank(mine, role)
    const member = await tx
      .selectFrom("auth_member").innerJoin("auth_user", "auth_user.id", "auth_member.user_id").select("auth_user.id")
      .where("organization_id", "=", id).where("email", "=", email).executeTakeFirst()
    if (member) throw new Refusal(409, "already_member", "They are a member already.")
    const waiting = await tx.selectFrom("auth_invitation").select("role").where("organization_id", "=", id).where("email", "=", email).executeTakeFirst()
    if (waiting) needRank(mine, waiting.role)
    // A new one takes the place of the one before, whose link ends.
    await tx.deleteFrom("auth_invitation").where("organization_id", "=", id).where("email", "=", email).execute()
    const row = { id: newId(), token_hash: hashSecret(token), organization_id: id, email, role, invited_by: current.user.id, created_at: time, expires_at: time + WEEK }
    await tx.insertInto("auth_invitation").values(row).execute()
    return row
  })
  mailInvitation(email, token)
  return c.json({ invitation: showInvitation(invitation) })
})

organizationRoutes.delete("/organizations/:id/invitations/:invitation", async (c) => {
  const [id, invitationId] = [idIn(c, "id"), idIn(c, "invitation")]
  await change(await needUser(c), id, async (tx, mine) => {
    needRank(mine)
    const gone = await tx.deleteFrom("auth_invitation").where("id", "=", invitationId).where("organization_id", "=", id).returning("role").executeTakeFirst()
    if (!gone) throw notFound()
    needRank(mine, gone.role)
  })
  return c.json({ ok: true })
})

/** What the page behind the link shows. Whoever has the link may see it. */
organizationRoutes.post("/invitation", async (c) => {
  const found = await findInvitation(readFields(c, "token").token)
  if (!found) throw invalidInvitation()
  return c.json({ email: found.email, role: found.role, organization: { name: found.name } })
})

organizationRoutes.post("/invitation/finish", async (c) => {
  const { token } = readFields(c, "token")
  const current = await needUser(c)
  try {
    const { organization, role } = await accept(current, token)
    return c.json({ organization: show(organization, role) })
  } catch (error) {
    if (error instanceof Refusal && error.code === "confirm_email" && isUnproven(current.user)) await askToConfirm(c, current.user)
    throw error
  }
})
