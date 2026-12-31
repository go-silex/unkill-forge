import { afterEach, expect, test, vi } from 'vitest'
import { startPanel } from '../../src/reading-room/browser/panel-runtime'

afterEach(() => vi.unstubAllGlobals())

const origin = 'https://read.forge.example'
const viewer = { id: 'alice', affiliation: 'internal', access: 'manager' }
const comment = (id: string, extra: object = {}) => ({
  id,
  status: 'open',
  scope: 'internal',
  target: null,
  author: { id: 'alice', name: 'Alice', kind: 'human' },
  body: `Body ${id}`,
  revision: 1,
  createdAt: 1700000000000,
  editedAt: null,
  replies: [],
  ...extra,
})
const labels = {
  loading: 'Loading',
  slide: 'Slide {n}',
  elsewhere: 'Elsewhere {path}',
  entry: 'Other entry',
  artefact: 'Whole document',
  pending: 'Locating',
  orphaned: 'Lost',
  passage: 'Passage',
  reply: 'Reply',
  edit: 'Edit',
  send: 'Send',
  save: 'Save',
  cancel: 'Cancel',
  deleted: 'Deleted',
  bot: 'Bot',
  edited: 'Edited',
  delete: 'Delete',
  confirmDelete: 'Confirm deletion',
  internal: 'Internal',
  shared: 'Shared',
  resolvedBy: 'Resolved by {name}',
  resolve: 'Resolve',
  reopen: 'Reopen',
  errors: { unavailable: 'Unavailable', session: 'Sign in', forbidden: 'Not allowed' },
}

class Node {
  children: Node[] = []
  parentElement: Node | null = null
  dataset: Record<string, string> = {}
  attrs: Record<string, string> = {}
  textContent = ''
  hidden = false
  disabled = false
  readOnly = false
  checked = false
  value = ''
  focused = false
  constructor(public tag = 'div') {}
  get childElementCount() {
    return this.children.length
  }
  get classList() {
    return { contains: (name: string) => (this.attrs.class || '').split(' ').includes(name) }
  }
  get elements(): Record<string, Node> {
    const result: Record<string, Node> = {}
    for (const node of this.descendants()) if (node.attrs.name) result[node.attrs.name] = node
    return result
  }
  get selectedOptions() {
    return this.children.filter((node) => node.value === this.value)
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value
    if (name.startsWith('data-'))
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value
    if (name === 'value') this.value = value
  }
  removeAttribute(name: string) {
    delete this.attrs[name]
  }
  append(...nodes: Node[]) {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
  }
  replaceChildren(...nodes: Node[]) {
    this.children = []
    this.append(...nodes)
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children = this.parentElement.children.filter((node) => node !== this)
  }
  focus() {
    this.focused = true
  }
  reset() {
    for (const node of this.descendants()) if (node.tag === 'textarea') node.value = ''
  }
  *descendants(): Generator<Node> {
    for (const child of this.children) {
      yield child
      yield* child.descendants()
    }
  }
  matches(selector: string) {
    if (selector === 'form') return this.tag === 'form'
    if (selector === 'button[data-action]') return this.tag === 'button' && this.dataset.action !== undefined
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1))
    const attr = selector.match(/^\[data-([\w-]+)="([^"]+)"\]$/)
    if (attr) return this.dataset[attr[1].replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] === attr[2]
    const opt = selector.match(/^option\[value="([^"]+)"\]$/)
    if (opt) return this.tag === 'option' && this.value === opt[1]
    if (selector === 'button[type="submit"]') return this.tag === 'button' && this.attrs.type === 'submit'
    return false
  }
  querySelector(selector: string): Node | null {
    return [...this.descendants()].find((node) => node.matches(selector)) || null
  }
  closest(selector: string): Node | null {
    let node: Node | null = this
    while (node) {
      if (node.matches(selector)) return node
      node = node.parentElement
    }
    return null
  }
}

function fixture(fetcher: (url: string, init: RequestInit) => Promise<Response>) {
  const listeners: Record<string, (event: unknown) => void> = {}
  const posts: {
    message: { type: string; anchors: { handle: string }[]; index?: number }
    origin: string
  }[] = []
  const frameWindow = {
    postMessage: (message: { type: string; anchors: { handle: string }[]; index?: number }, target: string) =>
      posts.push({ message, origin: target }),
  }
  const frame = { src: `${origin}/guest`, contentWindow: frameWindow }
  const root = new Node()
  root.dataset = { labels: JSON.stringify(labels), endpoint: '/comments', locale: 'en', timeZone: 'UTC' }
  const list = new Node('ol'),
    orphans = new Node('ol'),
    empty = new Node(),
    orphanSection = new Node(),
    error = new Node(),
    status = new Node(),
    quote = new Node(),
    filter = new Node()
  const counts: Record<string, Node> = Object.fromEntries(
    ['here', 'all', 'open', 'resolved', 'orphaned'].map((key) => [key, new Node()]),
  )
  const options = (values: string[]) => {
    const select = new Node('select')
    for (const value of values) {
      const opt = new Node('option')
      opt.value = value
      select.append(opt)
    }
    select.value = values[0]
    return select
  }
  const target = options(['artefact', 'selection', 'slide'])
  target.setAttribute('name', 'forge-comment-target')
  for (const option of target.children.slice(1)) option.disabled = option.hidden = true
  const outside = new Node('input')
  outside.setAttribute('name', 'forge-comment-outside')
  const body = new Node('textarea')
  body.setAttribute('name', 'body')
  const submit = new Node('button')
  submit.setAttribute('type', 'submit')
  submit.disabled = true
  const composer = new Node('form')
  composer.dataset.scope = 'internal'
  composer.append(target, outside, body, submit)
  root.append(list, orphanSection, orphans, empty, error, status, quote, filter, composer)
  const radios: Record<string, Node> = {}
  for (const [name, values] of Object.entries({
    'forge-comments-where': ['all', 'slide'],
    'forge-comments-status': ['open', 'resolved'],
  })) {
    for (const value of values) {
      const node = new Node('input')
      node.value = value
      node.checked = value === values[0]
      radios[`${name}:${value}`] = node
    }
  }
  const lookup = root.querySelector.bind(root)
  root.querySelector = (selector: string) => {
    const fixed: Record<string, Node> = {
      '.forge-comments__threads': list,
      '.forge-comments__empty': empty,
      '.forge-comments__orphans': orphanSection,
      '.forge-comments__orphans ol': orphans,
      '.forge-comments__error': error,
      '.forge-comments__status': status,
      '.forge-comments__composer': composer,
      '[data-selection]': quote,
      '[data-filter="where"]': filter,
    }
    if (fixed[selector]) return fixed[selector]
    const count = selector.match(/^\[data-count="([^"]+)"\]$/)
    if (count) return counts[count[1]]
    const radio = selector.match(/^input\[name="([^"]+)"\](?::checked|\[value="([^"]+)"\])$/)
    if (radio)
      return radio[2]
        ? radios[`${radio[1]}:${radio[2]}`]
        : Object.entries(radios).find(([key, node]) => key.startsWith(`${radio[1]}:`) && node.checked)?.[1] ||
            null
    const reply = selector.match(/^li\[data-thread="([^"]+)"\] > form\[data-form="reply"\]$/)
    if (reply)
      return (
        [...root.descendants()]
          .find((node) => node.tag === 'li' && node.dataset.thread === reply[1])
          ?.children.find((node) => node.tag === 'form' && node.dataset.form === 'reply') || null
      )
    return lookup(selector)
  }
  const document = {
    getElementById: (id: string) => (id === 'forge-comments-panel' ? root : frame),
    createElement: (tag: string) => new Node(tag),
    querySelectorAll: () => [],
  }
  const window = {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners[type] = handler
    },
  }
  Object.assign(root, {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners[type] = handler
    },
  })
  vi.stubGlobal('CSS', { escape: (text: string) => text })
  startPanel(document as unknown as Document, window as unknown as Window, fetcher as typeof fetch)
  return {
    root,
    list,
    orphans,
    error,
    status,
    quote,
    target,
    outside,
    body,
    submit,
    composer,
    posts,
    counts,
    radios,
    message: (data: unknown, source: unknown = frameWindow, eventOrigin = origin) =>
      listeners.message({ data, source, origin: eventOrigin }),
    click: (node: Node) => listeners.click({ target: node }),
    submitForm: (node: Node) => listeners.submit({ target: node, preventDefault() {} }),
    change: (node: Node) => listeners.change({ target: node }),
    action: (action: string, id?: string) =>
      [...root.descendants()].find(
        (node) =>
          node.dataset.action === action && (!id || node.dataset.id === id || node.dataset.thread === id),
      )!,
  }
}
const ok = (data: unknown) => ({ ok: true, status: 200, type: 'basic', json: async () => data }) as Response
async function settled(predicate: () => boolean) {
  for (let turn = 0; turn < 100; turn++) {
    if (predicate()) return
    await Promise.resolve()
  }
  throw new Error('Panel did not reach the expected state')
}
const ready = {
  forge: 1,
  type: 'ready',
  path: 'index.html',
  revision: 1,
  drivable: true,
  keyed: true,
  slides: [
    { index: 1, key: 'one', title: 'One' },
    { index: 2, key: 'two', title: 'Two' },
  ],
  anchors: [],
}

test('loads paginated threads and follows trusted guest placements, selections and resets', async () => {
  const requests: string[] = []
  const page = fixture(async (url) => {
    requests.push(url)
    return ok(
      url.includes('cursor=')
        ? {
            viewer,
            threads: [comment('lost', { target: { path: 'missing.html' } })],
            missingPaths: ['missing.html'],
            revision: 1,
            origins: {},
          }
        : {
            viewer,
            threads: [comment('first', { target: { quote: { exact: 'Passage' }, slide: { index: 1 } } })],
            missingPaths: [],
            revision: 1,
            origins: {},
            nextCursor: 'next token',
          },
    )
  })
  await settled(() => page.status.textContent === '')
  expect(requests).toEqual(['/comments', '/comments?cursor=next%20token'])
  expect(page.counts.all.textContent).toBe('2')
  expect(page.orphans.children).toHaveLength(1)
  page.message(ready, {})
  expect(page.posts).toHaveLength(0)
  page.message(ready)
  const highlight = page.posts.find((post) => post.message.type === 'highlight')!
  expect(highlight.origin).toBe(origin)
  expect(highlight.message.anchors).toHaveLength(2)
  const handle = highlight.message.anchors[0].handle
  page.message({ forge: 1, type: 'anchored', results: [{ handle, state: 'anchored', index: 2 }] })
  page.message({ forge: 1, type: 'slide', index: 2, key: 'two' })
  expect(page.counts.here.textContent).toBe('1')
  page.click(page.action('show', 'first'))
  expect(page.posts.slice(-2).map((post) => post.message.type)).toEqual(['goto', 'highlight'])
  expect(page.posts.at(-2)?.message.index).toBe(2)
  page.message({
    forge: 1,
    type: 'selection',
    target: {
      quote: { exact: 'Selected', prefix: 'pre' },
      path: 'index.html',
      slide: { key: 'two', index: 2 },
    },
  })
  expect(page.target.value).toBe('selection')
  expect(page.quote.textContent).toBe('Selected')
  page.message({ ...ready, slides: [] })
  expect(page.target.value).toBe('artefact')
  expect(page.quote.textContent).toBe('')
})

test('edits, replies, resolves and confirms deletion while preserving busy and form state', async () => {
  const writes: { action: string; id?: string; body?: string; status?: string }[] = []
  let threads = [
    comment('one', {
      replies: [
        comment('reply', { author: { id: 'bot', name: 'Bot', kind: 'bot' }, editedAt: 1700000000001 }),
      ],
    }),
  ]
  const page = fixture(async (_url, init) => {
    if (init.method === 'POST') {
      const data = JSON.parse(init.body as string)
      writes.push(data)
      if (data.action === 'delete') threads = []
      return ok({})
    }
    return ok({ viewer, threads, missingPaths: [], revision: 1, origins: {} })
  })
  await settled(() => page.status.textContent === '')
  page.click(page.action('edit', 'one'))
  const edit = [...page.root.descendants()].find(
    (node) => node.tag === 'form' && node.dataset.form === 'edit',
  )!
  expect(edit.elements.body.value).toBe('Body one')
  expect(edit.elements.body.focused).toBe(true)
  edit.elements.body.value = 'Updated'
  page.submitForm(edit)
  expect(page.composer.attrs['aria-busy']).toBeUndefined()
  expect(page.root.attrs['aria-busy']).toBe('true')
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[0]).toEqual({ action: 'edit', id: 'one', body: 'Updated' })
  expect(page.root.attrs['aria-busy']).toBeUndefined()
  page.click(page.action('reply', 'one'))
  const reply = [...page.root.descendants()].find(
    (node) => node.tag === 'form' && node.dataset.form === 'reply',
  )!
  expect(reply.hidden).toBe(false)
  reply.elements.body.value = 'A reply'
  page.submitForm(reply)
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[1]).toEqual({ action: 'reply', id: 'one', body: 'A reply' })
  expect(reply.hidden).toBe(true)
  page.click(page.action('status', 'one'))
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[2]).toEqual({ action: 'status', id: 'one', status: 'resolved' })
  const remove = page.action('delete', 'one')
  page.click(remove)
  expect(remove.textContent).toBe('Confirm deletion')
  expect(writes).toHaveLength(3)
  page.click(remove)
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[3]).toEqual({ action: 'delete', id: 'one' })
  expect(page.counts.all.textContent).toBe('0')
})

test('surfaces session and write errors without discarding composer input', async () => {
  let fail = true
  const page = fixture(async (_url, init) => {
    if (init.method === 'POST')
      return { ok: false, status: 403, type: 'basic', json: async () => ({ error: 'forbidden' }) } as Response
    if (fail) {
      fail = false
      return { ok: false, status: 401, type: 'basic' } as Response
    }
    return ok({ viewer, threads: [], missingPaths: [], revision: 1, origins: {} })
  })
  await settled(() => page.status.textContent === '')
  expect(page.error.textContent).toBe('Sign in')
  expect(page.submit.disabled).toBe(true)
  const second = fixture(async (_url, init) =>
    init.method === 'POST'
      ? ({ ok: false, status: 403, type: 'basic', json: async () => ({ error: 'forbidden' }) } as Response)
      : ok({ viewer, threads: [], missingPaths: [], revision: 1, origins: {} }),
  )
  await settled(() => second.status.textContent === '')
  second.body.value = 'Do not lose this'
  second.submitForm(second.composer)
  await settled(() => !second.root.attrs['aria-busy'])
  expect(second.error.textContent).toBe('Not allowed')
  expect(second.body.value).toBe('Do not lose this')
  expect(second.submit.disabled).toBe(false)
})

test('showing a comment outside the team lasts for one comment', async () => {
  const scopes: string[] = []
  let accept = false
  const page = fixture(async (_url, init) => {
    if (init.method !== 'POST') return ok({ viewer, threads: [], missingPaths: [], revision: 1, origins: {} })
    scopes.push(JSON.parse(init.body as string).scope)
    if (accept) return ok({})
    throw new TypeError('offline')
  })
  await settled(() => page.status.textContent === '')
  const send = async () => {
    page.body.value = 'Note'
    page.submitForm(page.composer)
    await settled(() => !page.root.attrs['aria-busy'])
  }
  page.outside.checked = true
  await send()
  // A refused comment keeps its text and its choice.
  expect(page.outside.checked).toBe(true)
  accept = true
  await send()
  expect(page.outside.checked).toBe(false)
  await send()
  expect(scopes).toEqual(['shared', 'shared', 'internal'])
})

test('composer posts slide and selection targets, and ignores invalid and stale guest hints', async () => {
  const writes: unknown[] = []
  const page = fixture(async (_url, init) => {
    if (init.method === 'POST') {
      writes.push(JSON.parse(init.body as string))
      return ok({})
    }
    return ok({ viewer, threads: [], missingPaths: [], revision: 1, origins: {} })
  })
  await settled(() => page.status.textContent === '')
  page.message(ready, undefined, 'https://other.example')
  expect(page.target.querySelector('option[value="slide"]')?.disabled).toBe(true)
  page.message(ready)
  page.message({ forge: 1, type: 'slide', index: 1, key: 'untrusted' })
  page.target.value = 'slide'
  page.change(page.target)
  page.body.value = 'About slide one'
  page.submitForm(page.composer)
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[0]).toEqual({
    action: 'add',
    body: 'About slide one',
    target: { type: 'slide', index: 1, key: 'one', path: 'index.html' },
    scope: 'internal',
  })
  expect(page.body.value).toBe('')
  page.message({
    forge: 1,
    type: 'selection',
    target: { quote: { exact: 'quoted', prefix: 'pre' }, path: 'index.html' },
  })
  page.body.value = 'About this passage'
  page.submitForm(page.composer)
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[1]).toEqual({
    action: 'add',
    body: 'About this passage',
    target: { type: 'quote', exact: 'quoted', prefix: 'pre', path: 'index.html' },
    scope: 'internal',
  })
  page.message({ forge: 1, type: 'selection', target: { quote: { exact: '' } } })
  expect(page.quote.textContent).toBe('')
  expect(page.target.value).toBe('slide')
  page.message({ forge: 1, type: 'slide', index: 99 })
  expect(page.target.value).toBe('artefact')
})

test('a page without slides offers its selection, never a slide, and drops stale or oversized selections', async () => {
  const writes: unknown[] = []
  const page = fixture(async (_url, init) => {
    if (init.method === 'POST') {
      writes.push(JSON.parse(init.body as string))
      return ok({})
    }
    return ok({ viewer, threads: [], missingPaths: [], revision: 1, origins: {} })
  })
  await settled(() => page.status.textContent === '')
  const selectionOption = page.target.querySelector('option[value="selection"]')!
  const slideOption = page.target.querySelector('option[value="slide"]')!
  const pageReady = {
    ...ready,
    drivable: false,
    keyed: false,
    slides: [],
    anchors: [{ id: 'risks', title: 'Risks' }],
  }
  page.message(pageReady)
  expect(selectionOption.disabled).toBe(true)
  const selected = {
    quote: { exact: 'Budget is approved', prefix: 'Risks ', suffix: ' in May' },
    path: 'index.html',
    element: { type: 'CssSelector', value: '#risks > p:nth-of-type(2)' },
  }
  page.message({ forge: 1, type: 'selection', target: selected })
  expect(selectionOption.disabled).toBe(false)
  expect(slideOption.disabled).toBe(true)
  expect(page.target.value).toBe('selection')
  expect(page.quote.textContent).toBe('Budget is approved')
  expect(page.quote.hidden).toBe(false)
  page.target.value = 'artefact'
  page.change(page.target)
  expect(page.quote.hidden).toBe(true)
  page.target.value = 'selection'
  page.change(page.target)
  page.body.value = 'Check this figure'
  page.submitForm(page.composer)
  await settled(() => !page.root.attrs['aria-busy'])
  expect(writes[0]).toEqual({
    action: 'add',
    body: 'Check this figure',
    target: {
      type: 'quote',
      exact: 'Budget is approved',
      prefix: 'Risks ',
      suffix: ' in May',
      path: 'index.html',
      element: '#risks > p:nth-of-type(2)',
    },
    scope: 'internal',
  })
  page.message({ ...pageReady, path: 'appendix.html' })
  expect(page.target.value).toBe('artefact')
  expect(selectionOption.disabled).toBe(true)
  expect(page.quote.textContent).toBe('')
  page.message({ forge: 1, type: 'selection', target: { quote: { exact: 'x'.repeat(1001) } } })
  expect(selectionOption.disabled).toBe(true)
  expect(page.target.value).toBe('artefact')
})

test('cancel restores edit and reply forms and filters threads by slide and status', async () => {
  const page = fixture(async () =>
    ok({
      viewer,
      missingPaths: [],
      revision: 1,
      origins: {},
      threads: [
        comment('open', { target: { slide: { index: 1 } } }),
        comment('resolved', {
          status: 'resolved',
          resolvedBy: { name: 'Alice' },
          target: { slide: { index: 2 } },
        }),
        comment('deleted', { deleted: true, replies: [comment('survivor')] }),
      ],
    }),
  )
  await settled(() => page.status.textContent === '')
  page.click(page.action('edit', 'open'))
  const edit = [...page.root.descendants()].find((node) => node.dataset.form === 'edit')!
  const article = edit.parentElement!
  expect(article.children.some((node) => node.hidden)).toBe(true)
  page.click([...edit.descendants()].find((node) => node.dataset.action === 'cancel')!)
  expect(article.querySelector('form')).toBeNull()
  expect(article.children.every((node) => !node.hidden)).toBe(true)
  page.click(page.action('reply', 'deleted'))
  const reply = [...page.root.descendants()].find(
    (node) => node.tag === 'form' && node.dataset.id === 'survivor',
  )!
  reply.elements.body.value = 'discarded'
  page.click([...reply.descendants()].find((node) => node.dataset.action === 'cancel')!)
  expect(reply.hidden).toBe(true)
  expect(reply.elements.body.value).toBe('')
  page.message(ready)
  const anchors = page.posts.find((post) => post.message.type === 'highlight')!.message.anchors
  page.message({
    forge: 1,
    type: 'anchored',
    results: [
      { handle: anchors[0].handle, state: 'anchored', index: 1 },
      { handle: anchors[1].handle, state: 'anchored', index: 2 },
    ],
  })
  page.message({ forge: 1, type: 'slide', index: 2 })
  page.radios['forge-comments-where:all'].checked = false
  page.radios['forge-comments-where:slide'].checked = true
  page.radios['forge-comments-status:open'].checked = false
  page.radios['forge-comments-status:resolved'].checked = true
  const changed = page.radios['forge-comments-status:resolved']
  changed.setAttribute('name', 'forge-comments-status')
  Object.assign(changed, { name: 'forge-comments-status' })
  page.change(changed)
  expect(page.list.children.map((node) => node.dataset.thread)).toEqual(['resolved'])
  expect(page.counts.here.textContent).toBe('1')
})

test('removing a thread clears its guest handle and failed networks show the unavailable message', async () => {
  let threads = [comment('one', { target: { path: 'index.html', quote: { exact: 'text' } } })]
  const page = fixture(async (_url, init) => {
    if (init.method === 'POST') {
      threads = []
      return ok({})
    }
    return ok({ viewer, threads, missingPaths: [], revision: 1, origins: {} })
  })
  await settled(() => page.status.textContent === '')
  page.message(ready)
  const handle = page.posts.find((post) => post.message.type === 'highlight')!.message.anchors[0].handle
  page.click(page.action('delete', 'one'))
  page.click(page.action('delete', 'one'))
  await settled(() => !page.root.attrs['aria-busy'])
  expect(page.posts.at(-1)?.message).toEqual({ forge: 1, type: 'clear', handles: [handle] })
  const offline = fixture(async () => {
    throw new Error('offline')
  })
  await settled(() => offline.status.textContent === '')
  expect(offline.error.textContent).toBe('Unavailable')
  const malformed = fixture(async () => ok(null))
  await settled(() => malformed.status.textContent === '')
  expect(malformed.error.textContent).toBe('Unavailable')
})
