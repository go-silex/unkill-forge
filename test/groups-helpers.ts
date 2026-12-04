import { expect } from 'vitest'
import {
  admin,
  type Browser,
  flashNavigation,
  formValue,
  type Handle,
  listedId,
  location,
  provider,
  runtime,
} from './http'
import { mockProvider } from './oidc'

export const membersPath = '/admin/members'
export const groupsPath = '/groups'

interface IdentityClaims {
  token: { email: string; hd: string }
  userinfo: { email: string; hd: string }
}

interface GroupIdp {
  issue(authorize: URL, subject: string, claims: IdentityClaims): Promise<URL>
  signedIn(send: Handle, subject: string, claims: IdentityClaims): Promise<Browser>
}

interface GroupFixture {
  send: Handle
  idp: GroupIdp
  owner: Browser
}

interface Group {
  path: string
  groupId: string
}

export function identity(subject: string): IdentityClaims {
  const claims = { email: `${subject}@example.com`, hd: 'example.com' }
  return { token: claims, userinfo: claims }
}

export async function groupFixture(overrides: Parameters<typeof runtime>[0] = {}): Promise<GroupFixture> {
  const send = runtime({
    ADMIN_EMAILS: identity(admin).userinfo.email,
    AUTH_PROVIDERS: JSON.stringify([
      { ...provider, hostedDomains: ['example.com'], autoJoinRole: undefined },
    ]),
    ...overrides,
  })
  const idp = mockProvider()
  const owner = await idp.signedIn(send, admin, identity(admin))
  return { send, idp, owner }
}

export async function page(browser: Browser, path: string | URL) {
  const response = await browser.request(path, { headers: flashNavigation })
  expect(response.status).toBe(200)
  return response.text()
}

export async function change(browser: Browser, path: string, values: Record<string, string>) {
  const response = await browser.post(path, values)
  expect(response.status).toBe(303)
  return page(browser, location(response))
}

export async function createGroup(owner: Browser, slug: string, name: string, affiliation = 'external') {
  await change(owner, groupsPath, { action: 'create', slug, name, affiliation })
  const path = `${groupsPath}/${slug}`
  const groupId = formValue(await page(owner, path), 'groupId')
  return { path, groupId }
}

export async function addMember(fixture: GroupFixture, subject: string, affiliation = 'external') {
  const { send, idp, owner } = fixture
  const browser = await idp.signedIn(send, subject, identity(subject))
  const id = await listedId(owner, membersPath, identity(subject).userinfo.email)
  await change(owner, membersPath, { action: 'admit', id, affiliation, role: 'member' })
  return { browser, id }
}

export function groupChange(
  browser: Browser,
  group: Group,
  action: string,
  fields: Record<string, string> = {},
) {
  return change(browser, group.path, { ...fields, action, groupId: group.groupId })
}

export async function groupInvite(browser: Browser, group: Group) {
  const response = await browser.post(group.path, { action: 'create-invite', groupId: group.groupId })
  return revealInvite(browser, response, group.path)
}

export async function revealInvite(browser: Browser, response: Response, path: string) {
  expect(response.status).toBe(303)
  const destination = location(response)
  expect(destination.pathname).toBe(path)
  const html = await page(browser, destination)
  const link = /https:\/\/[^\s"<>]+\/invite\/[\w-]{43}/.exec(html)?.[0]
  if (!link) throw new Error('Expected the one-use invitation URL')
  expect(destination.href).not.toContain(link.split('/').at(-1))
  expect(await page(browser, destination)).not.toContain(link)
  return link
}

async function openInvitation(browser: Browser, link: string) {
  const entry = await browser.request(link)
  expect(entry.status).toBe(303)
  const login = await page(browser, location(entry))
  const providerLink = /href="(\/login\/team\?invite=[\w-]{43})"/.exec(login)?.[1]
  if (!providerLink) throw new Error('Expected the context-bound OIDC provider link')
  const start = await browser.request(providerLink)
  expect(start.status).toBe(302)
  return location(start)
}

export async function inviteCallback(browser: Browser, idp: GroupIdp, link: string, subject: string) {
  return idp.issue(await openInvitation(browser, link), subject, identity(subject))
}
