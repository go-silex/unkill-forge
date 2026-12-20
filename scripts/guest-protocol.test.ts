import { expect, test } from 'bun:test'
import { startGuest } from '../src/reading-room/browser/guest-runtime.ts'
import { ready } from '../src/reading-room/browser/wire.ts'
import inlineScripts from '../src/reading-room/generated/inline-scripts.json'

const manageOrigin = 'https://manage.forge.example'
const readOrigin = 'https://read.forge.example'
const entry = `${readOrigin}/a/deck/index.html`

class Observer {
  callback: () => void
  target: ElementNode | null = null
  constructor(callback: () => void) {
    this.callback = callback
  }
  observe(target: ElementNode) {
    this.target = target
    target.ownerDocument?.observers.push(this)
  }
  disconnect() {
    const doc = this.target?.ownerDocument
    if (!doc) return
    doc.observers = doc.observers.filter((observer) => observer !== this)
  }
}

class HighlightSet {
  ranges: RangeNode[] = []
  add(range: RangeNode) {
    this.ranges.push(range)
  }
}

class NodeBase {
  nodeType: number
  parentNode: NodeBase | null = null
  parentElement: ElementNode | null = null
  childNodes: NodeBase[] = []
  previousSibling: NodeBase | null = null
  nextSibling: NodeBase | null = null
  ownerDocument: DocumentNode | null = null
  constructor(nodeType: number) {
    this.nodeType = nodeType
  }
  get children(): ElementNode[] {
    return this.childNodes.filter((node) => node instanceof ElementNode)
  }
  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('')
  }
  set textContent(value: string) {
    this.childNodes = []
    if (value) this.append(new TextNode(value))
  }
  contains(node: NodeBase | null): boolean {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }
  append(child: NodeBase) {
    child.parentNode = this
    child.ownerDocument = this.ownerDocument
    const previous = this.childNodes.at(-1) ?? null
    if (previous) {
      previous.nextSibling = child
      child.previousSibling = previous
    }
    this.childNodes.push(child)
    if (child instanceof ElementNode) {
      for (const descendant of walk(child)) descendant.ownerDocument = this.ownerDocument
    }
  }
  appendChild(child: NodeBase) {
    this.append(child)
  }
}

class TextNode extends NodeBase {
  nodeValue: string
  constructor(value: string) {
    super(3)
    this.nodeValue = value
  }
  get textContent() {
    return this.nodeValue
  }
  set textContent(value: string) {
    this.nodeValue = value
  }
}

class ClassList {
  element: ElementNode
  names: string[]
  constructor(element: ElementNode, value: string) {
    this.element = element
    this.names = value.split(/\s+/).filter(Boolean)
  }
  contains(name: string) {
    return this.names.includes(name)
  }
  add(name: string) {
    if (this.contains(name)) return
    this.names.push(name)
    this.sync()
  }
  remove(name: string) {
    if (!this.contains(name)) return
    this.names = this.names.filter((item) => item !== name)
    this.sync()
  }
  toggle(name: string, force?: boolean) {
    if (force === undefined ? this.contains(name) : !force) this.remove(name)
    else this.add(name)
  }
  sync() {
    this.element.attributes.class = this.names.join(' ')
    this.element.ownerDocument?.notify()
  }
}

class ElementNode extends NodeBase {
  tagName: string
  attributes: Record<string, string>
  id: string
  classList: ClassList
  scrolled = false
  content?: { firstElementChild: ElementNode }
  src = ''
  contentWindow: WindowNode | null = null
  contentDocument: DocumentNode | null = null
  listeners = new Map<string, Array<() => void>>()
  constructor(tag: string, attributes: Record<string, string> = {}) {
    super(1)
    this.tagName = tag.toUpperCase()
    this.attributes = { ...attributes }
    this.id = attributes.id ?? ''
    this.classList = new ClassList(this, attributes.class ?? '')
  }
  append(child: NodeBase) {
    super.append(child)
    child.parentElement = this
  }
  getAttribute(name: string) {
    return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value
    if (name === 'id') this.id = value
    if (name === 'class' || name === 'aria-current') this.ownerDocument?.notify()
  }
  removeAttribute(name: string) {
    delete this.attributes[name]
  }
  scrollIntoView() {
    this.scrolled = true
  }
  addEventListener(type: string, listener: () => void) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }
  dispatch(type: string) {
    return (this.listeners.get(type) ?? []).map((listener) => listener())
  }
}

class RangeNode {
  startContainer: NodeBase
  startOffset = 0
  endContainer: NodeBase
  endOffset = 0
  constructor(start: NodeBase) {
    this.startContainer = start
    this.endContainer = start
  }
  setStart(node: NodeBase, offset: number) {
    this.startContainer = node
    this.startOffset = offset
  }
  setEnd(node: NodeBase, offset: number) {
    this.endContainer = node
    this.endOffset = offset
  }
  comparePoint(node: NodeBase, offset: number) {
    let root = this.startContainer
    while (root.parentNode) root = root.parentNode
    let order = 0
    let point = -1
    let start = -1
    const visit = (current: NodeBase) => {
      const size = current instanceof TextNode ? current.nodeValue.length : current.childNodes.length
      for (let i = 0; i <= size; i++) {
        if (current === node && i === offset) point = order
        if (current === this.startContainer && i === this.startOffset) start = order
        order++
        if (current.childNodes[i]) visit(current.childNodes[i])
      }
    }
    visit(root)
    if (point < 0 || start < 0) throw new Error('point outside fixture')
    return Math.sign(point - start)
  }
  selectNodeContents(element: ElementNode) {
    this.startContainer = element
    this.startOffset = 0
    this.endContainer = element
    this.endOffset = element.childNodes.length
  }
  get commonAncestorContainer(): NodeBase {
    if (this.startContainer.contains(this.endContainer)) return this.startContainer
    let node: NodeBase | null = this.startContainer
    while (node && !node.contains(this.endContainer)) node = node.parentNode
    return node ?? this.startContainer
  }
  toString() {
    if (this.startContainer === this.endContainer && this.startContainer instanceof TextNode) {
      return this.startContainer.nodeValue.slice(this.startOffset, this.endOffset)
    }
    if (this.startContainer instanceof ElementNode && this.startContainer === this.endContainer) {
      const kids = this.startContainer.childNodes
      return kids
        .slice(this.startOffset, this.endOffset)
        .map((child) => child.textContent)
        .join('')
    }
    const texts = textNodes(this.commonAncestorContainer)
    let started = false
    let text = ''
    for (const node of texts) {
      if (this.endContainer instanceof ElementNode && this.endContainer.contains(node)) {
        return text
      }
      const value = node.nodeValue
      if (!started) {
        if (node === this.startContainer) {
          started = true
          text += value.slice(this.startOffset)
        } else if (this.startContainer.contains(node)) {
          started = true
          text += value
        }
        if (started && node === this.endContainer) return value.slice(this.startOffset, this.endOffset)
        continue
      }
      if (node === this.endContainer) return text + value.slice(0, this.endOffset)
      text += value
    }
    return text
  }
}

class DocumentNode {
  body: ElementNode
  head: ElementNode
  documentElement: ElementNode
  defaultView: WindowNode | null = null
  observers: Observer[] = []
  listeners = new Map<string, Array<() => void>>()
  constructor() {
    this.documentElement = new ElementNode('html')
    this.body = new ElementNode('body')
    this.head = new ElementNode('head')
    this.documentElement.ownerDocument = this
    this.body.ownerDocument = this
    this.head.ownerDocument = this
    this.documentElement.append(this.head)
    this.documentElement.append(this.body)
  }
  createElement(tag: string) {
    const element = new ElementNode(tag)
    element.ownerDocument = this
    return element
  }
  createRange() {
    return new RangeNode(this.body)
  }
  getElementById(id: string) {
    return walk(this.documentElement).find((element) => element.id === id) ?? null
  }
  addEventListener(type: string, listener: () => void) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }
  dispatch(type: string) {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
  notify() {
    for (const observer of [...this.observers]) observer.callback()
  }
}

type GuestMessage = { type: string } & Record<string, unknown>
type MessageEventLike = { data: unknown; origin: string; source: WindowNode }
type ClickEventLike = { detail: number; preventDefault: () => void; stopImmediatePropagation: () => void }
type WindowEventLike = MessageEventLike | ClickEventLike | { defaultPrevented: boolean }

class WindowNode {
  document: DocumentNode
  parent: WindowNode
  listeners = new Map<string, Array<(event?: WindowEventLike) => void>>()
  messages: Array<{ data: unknown; origin: string }> = []
  location: { href: string; origin: string; pathname: string; hash: string }
  selection: {
    anchorNode: NodeBase
    anchorOffset: number
    focusNode: NodeBase
    focusOffset: number
    isCollapsed: boolean
    rangeCount: number
    getRangeAt: (index: number) => RangeNode
    toString: () => string
  } | null = null
  Reveal?: {
    getSlides: () => ElementNode[]
    getCurrentSlide: () => ElementNode
    getIndices: (element: ElementNode) => { h: number; v: number }
    slide: (horizontal: number, vertical?: number) => void
    on: (event: string, listener: () => void) => void
  }
  CSS = { highlights: new Map<string, HighlightSet>() }
  Element = ElementNode
  Highlight = HighlightSet
  constructor(document = new DocumentNode()) {
    this.document = document
    this.parent = this
    document.defaultView = this
    const url = new URL(entry)
    this.location = { href: url.href, origin: url.origin, pathname: url.pathname, hash: '' }
    Object.defineProperty(this.location, 'hash', {
      get: () => new URL(this.location.href).hash,
      set: (value: string) => {
        const next = new URL(this.location.href)
        next.hash = value
        if (this.location.href === next.href) return
        this.location.href = next.href
        this.location.pathname = next.pathname
        this.dispatch('hashchange')
      },
    })
  }
  addEventListener(type: string, listener: (event?: WindowEventLike) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, listener: (event?: WindowEventLike) => void) {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    )
  }
  dispatch(type: string, event?: WindowEventLike) {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }
  getSelection() {
    return this.selection
  }
  postMessage(data: unknown, origin: string) {
    this.messages.push({ data, origin })
  }
}

function walk(root: ElementNode): ElementNode[] {
  return [root, ...root.children.flatMap((child) => walk(child))]
}

function textNodes(root: NodeBase): TextNode[] {
  const found: TextNode[] = []
  const step = (node: NodeBase) => {
    if (node instanceof TextNode) found.push(node)
    else for (const child of node.childNodes) step(child)
  }
  step(root)
  return found
}

function element(tag: string, attributes: Record<string, string>, ...children: Array<NodeBase | string>) {
  const node = new ElementNode(tag, attributes)
  for (const child of children) node.append(typeof child === 'string' ? new TextNode(child) : child)
  return node
}

function deckDocument(sections: ElementNode[]) {
  const doc = new DocumentNode()
  for (const section of sections) doc.body.append(section)
  return doc
}

function followHash(win: WindowNode, sections: ElementNode[], marker = 'active') {
  win.addEventListener('hashchange', () => {
    const value = win.location.hash.startsWith('#') ? win.location.hash.slice(1) : ''
    const position = /^\/?\d+$/.test(value) ? Number(value.replace(/^\//, '')) : 0
    const index = sections.findIndex((section, item) => section.id === value || item + 1 === position)
    if (index < 0) return
    for (const [item, section] of sections.entries()) section.classList.toggle(marker, item === index)
  })
}

async function mount(
  doc: DocumentNode,
  options: {
    classes?: string
    hash?: boolean
    reveal?: boolean
    marker?: string
    beforeLoad?: (guest: WindowNode, deck: WindowNode, frame: ElementNode) => void
  } = {},
) {
  const sections = doc.body.children.filter((child) => child.tagName === 'SECTION')
  const deck = new WindowNode(doc)
  if (options.hash) followHash(deck, sections, options.marker)
  if (options.reveal) {
    let current = 0
    deck.Reveal = {
      getSlides: () => sections,
      getCurrentSlide: () => sections[current] ?? sections[0],
      getIndices: (node) => ({ h: Math.max(sections.indexOf(node), 0), v: 0 }),
      slide: (horizontal) => {
        current = horizontal
      },
      on: () => undefined,
    }
  }
  const frame = new ElementNode('iframe')
  frame.src = entry
  frame.contentWindow = deck
  frame.contentDocument = doc
  const template = new ElementNode('template', { id: 'forge-guest-frame' })
  template.content = { firstElementChild: frame }
  const root = new ElementNode('main', { id: 'forge-guest' })
  const guestDoc = new DocumentNode()
  guestDoc.body.append(root)
  guestDoc.body.append(template)
  const guest = new WindowNode(guestDoc)
  const parent = new WindowNode()
  guest.parent = parent
  Object.assign(root, {
    dataset: { manageOrigin, path: 'index.html', revision: '4', slideClasses: options.classes ?? '' },
    replaceChildren: (...nodes: ElementNode[]) => {
      root.childNodes = []
      for (const node of nodes) root.append(node)
    },
  })
  if (typeof Bun === 'undefined') {
    startGuest(
      guest as unknown as Window,
      guestDoc as unknown as Document,
      Observer as unknown as typeof MutationObserver,
    )
  } else
    new Function('window', 'document', 'MutationObserver', inlineScripts.guest.code)(
      guest,
      guestDoc,
      Observer,
    )
  options.beforeLoad?.(guest, deck, frame)
  await Promise.all(frame.dispatch('load'))
  return { parent, guest, deck, doc, sections, frame }
}

function isGuestMessage(data: unknown): data is GuestMessage {
  if (!data || typeof data !== 'object' || !('type' in data)) return false
  return typeof data.type === 'string'
}
function messages(parent: WindowNode, type: string) {
  return parent.messages
    .filter((message) => message.origin === manageOrigin)
    .map((message) => message.data)
    .filter(isGuestMessage)
    .filter((message) => message.type === type)
}

function send(guest: WindowNode, data: unknown, origin = manageOrigin, source = guest.parent) {
  guest.dispatch('message', { data, origin, source })
}

function select(deck: WindowNode, node: TextNode, start: number, end: number) {
  const range = new RangeNode(node)
  range.setStart(node, start)
  range.setEnd(node, end)
  deck.selection = {
    anchorNode: node,
    anchorOffset: start,
    focusNode: node,
    focusOffset: end,
    isCollapsed: start === end,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => range.toString(),
  }
}

function selectAcross(
  deck: WindowNode,
  startNode: TextNode,
  startOffset: number,
  endNode: NodeBase,
  endOffset: number,
) {
  const range = new RangeNode(startNode)
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  deck.selection = {
    anchorNode: startNode,
    anchorOffset: startOffset,
    focusNode: endNode,
    focusOffset: endOffset,
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => range.toString(),
  }
}

function findText(doc: DocumentNode, value: string) {
  const node = textNodes(doc.body).find((item) => item.nodeValue.includes(value))
  if (!node) throw new Error(`missing text ${value}`)
  return node
}

test('reports and follows a keyed deck without driving it', async () => {
  const doc = deckDocument([
    element(
      'section',
      { 'data-forge-slide': 'intro', class: 'active' },
      element('h1', {}, 'Intro'),
      element('p', {}, 'Alpha'),
    ),
    element('section', { 'data-forge-slide': 'next' }, element('h2', {}, 'Next'), element('p', {}, 'Beta')),
  ])
  const room = await mount(doc)
  const opened = messages(room.parent, 'ready')[0]
  expect(ready({ data: opened, source: room.guest, origin: readOrigin }, readOrigin, room.guest)).toBe(true)
  expect(opened).toMatchObject({
    path: 'index.html',
    revision: 4,
    keyed: true,
    drivable: false,
    anchors: [],
    slides: [
      { index: 1, key: 'intro', title: 'Intro' },
      { index: 2, key: 'next', title: 'Next' },
    ],
  })
  expect(messages(room.parent, 'slide')[0]).toEqual({ forge: 1, type: 'slide', index: 1, key: 'intro' })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(messages(room.parent, 'slide')).toHaveLength(1)
  room.sections[0]?.classList.remove('active')
  room.sections[1]?.classList.add('active')
  expect(messages(room.parent, 'slide').at(-1)).toEqual({ forge: 1, type: 'slide', index: 2, key: 'next' })
  expect(room.parent.messages.every((message) => message.origin === manageOrigin)).toBe(true)
})

test('keys a data-forge-slide deck by position when a key is repeated', async () => {
  const doc = deckDocument([
    element('section', { 'data-forge-slide': 'same', class: 'active' }, element('h1', {}, 'One')),
    element('section', { 'data-forge-slide': 'same' }, element('h1', {}, 'Two')),
  ])
  const opened = messages((await mount(doc)).parent, 'ready')[0]
  expect(opened?.slides).toEqual([
    { index: 1, title: 'One' },
    { index: 2, title: 'Two' },
  ])
  expect(opened).toMatchObject({ keyed: false })
})

test('drives a reveal deck through its API and follows the reported slide', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide' }, element('h2', {}, 'First')),
    element('section', { class: 'slide' }, element('h2', {}, 'Second')),
  ])
  const room = await mount(doc, { reveal: true })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({
    keyed: false,
    drivable: true,
    slides: [
      { index: 1, title: 'First' },
      { index: 2, title: 'Second' },
    ],
  })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.Reveal?.getCurrentSlide()).toBe(room.sections[1])
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
})

test('drives a class-and-hash section deck and follows a configured class', async () => {
  const doc = deckDocument([
    element(
      'section',
      { id: 'one', class: 'slide present' },
      element('h2', {}, 'One'),
      element('p', {}, 'Alpha'),
    ),
    element('section', { id: 'two', class: 'slide' }, element('h2', {}, 'Two'), element('p', {}, 'Beta')),
  ])
  const room = await mount(doc, {
    hash: true,
    classes: 'present',
    marker: 'present',
    beforeLoad: (_guest, deck) => {
      deck.location.hash = '#one'
    },
  })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: true, keyed: false })
  expect(messages(room.parent, 'slide')[0]).toMatchObject({ index: 1 })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.location.hash).toBe('#two')
  expect(room.sections[1]?.classList.contains('present')).toBe(true)
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
  send(room.guest, { forge: 1, type: 'goto', index: 1 }, 'https://evil.example')
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
  send(room.guest, { forge: 1, type: 'goto', index: 1 }, manageOrigin, room.deck)
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
})

test('drives a raw fragment router with punctuation and a configured current class', async () => {
  const doc = deckDocument([
    element('section', { id: 'chapitre:1', class: 'slide present' }, 'One'),
    element('section', { id: 'chapitre:2', class: 'slide' }, 'Two'),
  ])
  const room = await mount(doc, {
    hash: true,
    classes: 'present',
    marker: 'present',
    beforeLoad: (_guest, deck) => {
      deck.location.hash = '#chapitre:1'
    },
  })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: true, current: 1 })
  expect(room.deck.location.hash).toBe('#chapitre:1')
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.location.hash).toBe('#chapitre:2')
  expect(room.sections[1]?.classList.contains('present')).toBe(true)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
})

test('declared deck drives normal reversals and an instant settled preview', async () => {
  const doc = deckDocument([
    element('section', { 'data-forge-slide': 'legacy' }, 'One'),
    element('section', {}, 'Two'),
    element('section', {}, 'Three'),
  ])
  let current = 1
  let settled = 1
  let changed = (_index: number) => {}
  const pending: Array<() => void> = []
  const calls: unknown[][] = []
  const room = await mount(doc, {
    reveal: true,
    beforeLoad: (_guest, deck) => {
      Object.assign(deck, {
        ForgeDeck: {
          version: 1,
          slides: () => doc.body.children.map((el, i) => ({ el, key: `k${i}`, title: `Title ${i}` })),
          current: () => current,
          onChange: (listener: (index: number) => void) => {
            changed = listener
            return () => {}
          },
          go: (...args: [number, { instant?: boolean }?]) => {
            calls.push(args)
            const [index, opts] = args
            if (opts?.instant) {
              current = settled = index
              changed(index)
              return
            }
            pending.push(() => {
              current = settled = index
              changed(index)
            })
          },
        },
      })
    },
  })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({
    drivable: true,
    instant: true,
    current: 1,
    keyed: true,
    slides: [
      { index: 1, key: 'k0', title: 'Title 0' },
      { index: 2, key: 'k1' },
      { index: 3, key: 'k2' },
    ],
  })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  send(room.guest, { forge: 1, type: 'goto', index: 3 })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(settled).toBe(1)
  for (const complete of pending) complete()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
  send(room.guest, { forge: 1, type: 'goto', index: 3, instant: true })
  expect(settled).toBe(3)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(3)
  send(room.guest, { forge: 1, type: 'goto', index: 1, instant: 'true' })
  expect(calls).toEqual([[2], [3], [2], [3, { instant: true }]])
})

test('declared uninitialized deck validates callbacks and cleans up on reload', async () => {
  const doc = deckDocument([element('section', {}, 'One'), element('section', {}, 'Two')])
  const listeners: Array<(index: number) => void> = []
  let closed = 0
  const room = await mount(doc, {
    beforeLoad: (_guest, deck) => {
      Object.assign(deck, {
        ForgeDeck: {
          version: 1,
          slides: () => doc.body.children.map((el) => ({ el })),
          current: () => 0,
          go: () => {},
          onChange: (listener: (index: number) => void) => {
            listeners.push(listener)
            return () => {
              closed++
            }
          },
        },
      })
    },
  })
  expect(messages(room.parent, 'ready')[0]).not.toHaveProperty('current')
  expect(messages(room.parent, 'slide')).toHaveLength(0)
  listeners[0]?.(3)
  listeners[0]?.(1.5)
  expect(messages(room.parent, 'slide')).toHaveLength(0)
  listeners[0]?.(2)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
  await Promise.all(room.frame.dispatch('load'))
  expect(closed).toBe(1)
  const count = messages(room.parent, 'slide').length
  listeners[0]?.(1)
  expect(messages(room.parent, 'slide')).toHaveLength(count)
  listeners[1]?.(1)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)
})

test('invalid declarations fall back without touching the hash', async () => {
  const invalid = [
    { version: 2 },
    { slides: (sections: ElementNode[]) => Array.from({ length: 1001 }, () => ({ el: sections[0] })) },
    { slides: () => [{ el: new DocumentNode().body }] },
    { slides: (sections: ElementNode[]) => [{ el: sections[0], key: 'x'.repeat(101) }] },
    { current: (): number => -1 },
    { current: (): number => 1.5 },
    {
      onChange: (listener: (index: number) => void) => {
        listener(3)
        return () => {}
      },
    },
    { slides: () => [{ el: { nodeType: 1 } }] },
    { slides: (sections: ElementNode[]) => [{ el: sections[0] }, { el: sections[0] }] },
    { slides: (sections: ElementNode[]) => [{ el: sections[0], key: '' }] },
    { slides: (sections: ElementNode[]) => [{ el: sections[0], title: 'x'.repeat(201) }] },
    { current: (): number => 3 },
    { onChange: () => null },
    {
      slides: () => {
        throw new Error('authored')
      },
    },
  ]
  for (const override of invalid) {
    const doc = deckDocument([
      element('section', { class: 'slide' }, 'One'),
      element('section', { class: 'slide' }, 'Two'),
    ])
    const room = await mount(doc, {
      reveal: true,
      beforeLoad: (_guest, deck) => {
        const sections = doc.body.children
        Object.assign(deck, {
          ForgeDeck: {
            version: 1,
            slides: () => sections.map((el) => ({ el })),
            current: (): number => 1,
            go: () => {},
            onChange: () => () => {},
            ...override,
            ...(override.slides ? { slides: () => override.slides?.(sections) } : {}),
          },
        })
      },
    })
    expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: true })
    expect(messages(room.parent, 'ready')[0]).not.toHaveProperty('instant')
    expect(room.deck.location.hash).toBe('')
    send(room.guest, { forge: 1, type: 'goto', index: 2 })
    expect(room.deck.Reveal?.getCurrentSlide()).toBe(room.sections[1])
  }
})

test('legacy deck becomes drivable only after an observed hash and never guesses missing ids', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide present', id: 'one' }, 'One'),
    element('section', { class: 'slide' }, 'Two'),
  ])
  const room = await mount(doc, { hash: true, classes: 'present', marker: 'present' })
  expect(room.deck.location.hash).toBe('')
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: false })
  room.deck.location.hash = '#one'
  expect(messages(room.parent, 'ready').at(-1)).toMatchObject({ drivable: true })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.location.hash).toBe('#one')
})

test('reports one-page anchors and scrolls to a goto anchor', async () => {
  const doc = deckDocument([
    element('section', { id: 'start' }, element('h2', {}, 'Start')),
    element('section', { id: 'end' }, element('h2', {}, 'End'), element('p', {}, 'Closing')),
  ])
  const room = await mount(doc)
  expect(messages(room.parent, 'ready')[0]).toMatchObject({
    slides: [],
    drivable: false,
    anchors: [
      { id: 'start', title: 'Start' },
      { id: 'end', title: 'End' },
    ],
  })
  send(room.guest, { forge: 1, type: 'goto', anchor: 'end' })
  expect(room.sections[1]?.scrolled).toBe(true)
})

test('a pointer click after selecting text stays on its slide, but a plain click still advances', async () => {
  const passage = 'Select this passage'
  const room = await mount(
    deckDocument([
      element('section', { class: 'slide active', id: 'one' }, element('p', {}, passage)),
      element('section', { class: 'slide', id: 'two' }, 'Next'),
    ]),
    { hash: true },
  )
  const node = findText(room.doc, passage)
  const deckClick = (detail = 1) => {
    let stopped = false
    room.deck.dispatch('click', {
      detail,
      preventDefault() {},
      stopImmediatePropagation() {
        stopped = true
      },
    })
    if (!stopped) room.deck.location.hash = '#two'
  }
  room.deck.dispatch('pointerdown')
  select(room.deck, node, 0, passage.length)
  room.doc.dispatch('selectionchange')
  deckClick()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)
  expect(messages(room.parent, 'selection').at(-1)?.target).toMatchObject({
    quote: { exact: passage },
    slide: { index: 1 },
  })

  room.deck.dispatch('pointerdown')
  room.deck.dispatch('selectstart', { defaultPrevented: false })
  select(room.deck, node, 0, passage.length)
  deckClick()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)

  room.deck.dispatch('pointerdown')
  select(room.deck, node, 0, passage.length - 1)
  room.doc.dispatch('selectionchange')
  select(room.deck, node, 0, passage.length)
  deckClick()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)

  room.deck.dispatch('pointerdown')
  room.deck.dispatch('pointermove')
  deckClick()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)

  room.deck.location.hash = '#one'
  deckClick(0)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)

  room.deck.location.hash = '#one'
  select(room.deck, node, 0, 0)
  room.deck.dispatch('pointerdown')
  deckClick()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
})

test('a selection resolves to the same passage after a slide is inserted, and is orphaned when it is gone', async () => {
  const passage = 'Unique passage here'
  const first = await mount(
    deckDocument([
      element('section', { class: 'slide active' }, element('h2', {}, 'Alpha'), element('p', {}, 'Opening')),
      element(
        'section',
        { id: 'kept', class: 'slide' },
        element('h2', {}, 'Beta'),
        element('p', {}, passage),
      ),
    ]),
    { hash: true },
  )
  const original = findText(first.doc, passage)
  const start = original.nodeValue.indexOf(passage)
  select(first.deck, original, start, start + passage.length)
  first.doc.dispatch('selectionchange')
  const selected = messages(first.parent, 'selection').at(-1)?.target
  if (!selected || typeof selected !== 'object') throw new Error('missing selection target')
  expect(selected).toMatchObject({
    path: 'index.html',
    slide: { index: 2 },
    quote: { type: 'TextQuoteSelector', exact: passage },
    element: { type: 'CssSelector' },
  })
  const elementValue =
    'element' in selected && selected.element && typeof selected.element === 'object'
      ? selected.element
      : null
  expect(elementValue && 'value' in elementValue && elementValue.value).toContain('#kept')

  const inserted = await mount(
    deckDocument([
      element('section', { class: 'slide active' }, element('h2', {}, 'Alpha'), element('p', {}, 'Opening')),
      element('section', { class: 'slide' }, element('h2', {}, 'Inserted'), element('p', {}, 'New slide')),
      element(
        'section',
        { id: 'kept', class: 'slide' },
        element('h2', {}, 'Beta'),
        element('p', {}, passage),
      ),
    ]),
    { hash: true },
  )
  send(inserted.guest, {
    forge: 1,
    type: 'highlight',
    anchors: [{ handle: 'h1', target: selected }],
    focus: 'h1',
  })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  expect(
    inserted.deck.CSS.highlights
      .get('forge-guest')
      ?.ranges.map((range) => range.toString())
      .join(''),
  ).toContain(passage)
  expect(inserted.sections[2]?.children.find((child) => child.tagName === 'P')?.scrolled).toBe(true)

  const gone = await mount(
    deckDocument([
      element('section', { class: 'slide active' }, element('h2', {}, 'Alpha'), element('p', {}, 'Opening')),
      element('section', { class: 'slide' }, element('h2', {}, 'Other'), element('p', {}, 'Nothing like it')),
    ]),
    { hash: true },
  )
  send(gone.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target: selected }] })
  expect(messages(gone.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'orphaned' }])
  expect(gone.deck.CSS.highlights.get('forge-guest')).toBeUndefined()
})

test('a repeated phrase stays on the selected copy after a slide is inserted', async () => {
  const phrase = 'the budget'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active' },
        element('h2', {}, 'Alpha'),
        element('p', {}, 'See the budget this year'),
      ),
      element(
        'section',
        { class: 'slide' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
    { hash: true },
  )
  const node = findText(first.doc, 'See the budget next quarter')
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active' },
        element('h2', {}, 'Alpha'),
        element('p', {}, 'See the budget this year'),
      ),
      element('section', { class: 'slide' }, element('h2', {}, 'Inserted'), element('p', {}, 'New slide')),
      element(
        'section',
        { class: 'slide' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
    { hash: true },
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }], focus: 'h1' })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[2])
})

test('a repeated phrase stays on the selected copy when a slide is inserted before it', async () => {
  const phrase = 'the budget'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Alpha'),
        element('p', {}, 'See the budget this year'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
  )
  const node = findText(first.doc, 'See the budget next quarter')
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'inserted' },
        element('h2', {}, 'Inserted'),
        element('p', {}, 'New slide'),
      ),
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Alpha'),
        element('p', {}, 'See the budget this year'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[2])
})

test('a long shared lead-in still keeps the selected copy after a leading insert', async () => {
  const phrase = 'the budget'
  const alpha = 'Carefully review the figures for the budget this year'
  const beta = 'Carefully review the figures for the budget next quarter'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Alpha'),
        element('p', {}, alpha),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, beta),
      ),
    ]),
  )
  const node = findText(first.doc, beta)
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const quote = (target as { quote?: { prefix?: string; suffix?: string } }).quote
  if (!quote?.prefix || quote.prefix.length < 32) throw new Error(`prefix too short: ${quote?.prefix}`)
  if (!quote.suffix) throw new Error('missing suffix')
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'inserted' },
        element('h2', {}, 'Inserted'),
        element('p', {}, 'New slide'),
      ),
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Alpha'),
        element('p', {}, alpha),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, beta),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[2])
})

test('a similar slide insert keeps the selected copy when the lead-in is short', async () => {
  const phrase = 'the budget'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Plan'),
        element('p', {}, 'Finish easily.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
  )
  const node = findText(first.doc, 'See the budget next quarter')
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const quote = (target as { quote?: { prefix?: string; suffix?: string } }).quote
  if (!quote?.suffix?.includes('next quarter')) throw new Error(`bad suffix: ${quote?.suffix}`)
  if (quote.prefix?.includes('easily')) {
    throw new Error(`prefix escaped the holder: ${quote.prefix}`)
  }
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Plan'),
        element('p', {}, 'Finish easily.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'copy' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget this year'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[2])
  expect(range?.startContainer.parentElement?.parentElement).not.toBe(inserted.sections[1])
  expect(range?.startContainer.parentElement?.textContent).toBe('See the budget next quarter')
})

test('an outside suffix does not move the selection to an earlier copy', async () => {
  const phrase = 'the budget'
  const lead = 'Carefully review the figures for '
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Alpha'),
        element('p', {}, `${lead}${phrase}`),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, `${lead}${phrase}`),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'end' },
        element('h2', {}, 'End'),
        element('p', {}, 'Ending marker text'),
      ),
    ]),
  )
  const node = textNodes(first.doc.body).filter((item) => item.nodeValue.includes(`${lead}${phrase}`))[1]
  if (!node) throw new Error('missing second copy')
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const quote = (target as { quote?: { prefix?: string; suffix?: string } }).quote
  if (quote?.suffix?.includes('Ending')) {
    throw new Error(`suffix escaped the holder: ${quote.suffix}`)
  }
  send(first.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(first.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'alpha' },
        element('h2', {}, 'Alpha'),
        element('p', {}, `${lead}${phrase}`),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'beta' },
        element('h2', {}, 'Beta'),
        element('p', {}, `${lead}${phrase}`),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'gap' },
        element('h2', {}, 'New slide'),
        element('p', {}, 'Gap'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'end' },
        element('h2', {}, 'End'),
        element('p', {}, 'Ending marker text'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[1])
})

test('a keyed similar slide keeps the passage when the difference is outside the quote window', async () => {
  const phrase = 'includes five seats'
  const shared = 'and the shared package finally! '
  const yearly = `Yearly billing locked at 290 euros ${shared}${phrase} for small teams.`
  const monthly = `Monthly billing locked at 29 euros ${shared}${phrase} for small teams.`
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'intro' },
        element('h2', {}, 'Intro'),
        element('p', {}, 'Opening remarks for the room'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, yearly),
      ),
    ]),
  )
  const node = findText(first.doc, phrase)
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'intro' },
        element('h2', {}, 'Intro'),
        element('p', {}, 'Opening remarks for the room'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'old' },
        element('h2', {}, 'Pricing'),
        element('p', {}, monthly),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, yearly),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[2])
})

test('a paragraph selection ending on the next element stays inside the slide', async () => {
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active' },
        element('h2', {}, 'Watch'),
        element('p', {}, 'We track spend weekly.'),
        element('p', {}, 'We will watch it monthly.'),
      ),
      element(
        'section',
        { class: 'slide' },
        element('h2', {}, 'Next steps'),
        element('p', {}, 'Hire and ship.'),
      ),
    ]),
    { hash: true },
  )
  const paragraph = first.sections[0].children[1]
  const text = paragraph.childNodes[0]
  if (!(text instanceof TextNode)) throw new Error('missing text')
  selectAcross(first.deck, text, 0, first.sections[0].children[2], 0)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target as {
    quote?: { exact?: string; prefix?: string; suffix?: string }
  }
  expect(target?.quote?.exact).toBe('We track spend weekly.')
  expect(target?.quote?.suffix?.includes('Hire')).toBe(false)
  expect(target?.quote?.suffix?.includes('monthly')).toBe(true)
  send(first.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(first.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 1 },
  ])
})

test('an unkeyed insert before keeps the quote on the designated passage', async () => {
  const phrase = 'the budget'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active' },
        element('h2', {}, 'Alpha'),
        element('p', {}, 'See the budget this year'),
      ),
      element(
        'section',
        { class: 'slide' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
    { hash: true },
  )
  const node = findText(first.doc, 'See the budget next quarter')
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const inserted = await mount(
    deckDocument([
      element('section', { class: 'slide' }, element('h2', {}, 'Inserted'), element('p', {}, 'New slide')),
      element(
        'section',
        { class: 'slide active' },
        element('h2', {}, 'Alpha'),
        element('p', {}, 'See the budget this year'),
      ),
      element(
        'section',
        { class: 'slide' },
        element('h2', {}, 'Beta'),
        element('p', {}, 'See the budget next quarter'),
      ),
    ]),
    { hash: true },
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 3 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement).toBe(inserted.sections[2])
})

test('a gone passage is orphaned when another exact copy remains', async () => {
  const phrase = '29 euros'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, `Plan A costs ${phrase} per seat.`),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'faq' },
        element('h2', {}, 'FAQ'),
        element('p', {}, `Rivals charge ${phrase} per seat.`),
      ),
    ]),
  )
  const node = findText(first.doc, `Plan A costs ${phrase} per seat.`)
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const gone = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs 39 euros per seat.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'faq' },
        element('h2', {}, 'FAQ'),
        element('p', {}, `Rivals charge ${phrase} per seat.`),
      ),
    ]),
  )
  send(gone.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(gone.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'orphaned' }])
  expect(gone.deck.CSS.highlights.get('forge-guest')?.ranges[0]).toBeUndefined()
})

test('a whole-holder selection still stores neighbouring slide context', async () => {
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'kpi' },
        element('h2', {}, 'Churn by month'),
        element('p', {}, 'We cut '),
        element('strong', {}, 'Churn'),
        element('p', {}, ' again.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'next' },
        element('h2', {}, 'Next'),
        element('p', {}, 'Hire and ship.'),
      ),
    ]),
  )
  const strong = first.sections[0].children[2]
  if (strong.tagName !== 'STRONG') throw new Error(`expected strong, got ${strong.tagName}`)
  const text = strong.childNodes[0]
  if (!(text instanceof TextNode)) throw new Error('missing bold text')
  // Select the whole holder (text node covering all of <strong>)
  select(first.deck, text, 0, text.nodeValue.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target as {
    quote?: { exact?: string; prefix?: string; suffix?: string }
  }
  expect(target?.quote?.exact).toBe('Churn')
  expect(target?.quote?.prefix?.includes('We cut')).toBe(true)
  expect(target?.quote?.suffix?.includes('again')).toBe(true)
  expect(target?.quote?.suffix?.includes('Hire')).toBe(false)
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'gap' },
        element('h2', {}, 'Gap'),
        element('p', {}, 'Spacer'),
      ),
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'kpi' },
        element('h2', {}, 'Churn by month'),
        element('p', {}, 'We cut '),
        element('strong', {}, 'Churn'),
        element('p', {}, ' again.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'next' },
        element('h2', {}, 'Next'),
        element('p', {}, 'Hire and ship.'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
})

test('a keyed inline quote keeps its passage when the mark has a trailing space', async () => {
  const phrase = '29 euros'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'pricing', id: 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs ', element('strong', {}, `${phrase} `), 'per seat.'),
      ),
    ]),
  )
  const strong = first.sections[0].children[1].children[0]
  const node = strong.childNodes[0]
  if (!(node instanceof TextNode)) throw new Error('missing bold text')
  select(first.deck, node, 0, phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target as {
    quote?: { exact?: string; suffix?: string }
  }
  expect(target?.quote?.exact).toBe(phrase)
  expect((target?.quote?.suffix ?? '').trim().length > 0).toBe(true)
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'copy', id: 'copy' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs ', element('strong', {}, `${phrase} `), 'per seat.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'pricing', id: 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs ', element('strong', {}, `${phrase} `), 'per seat.'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
})

test('a selection ending in collapsed whitespace across inlines keeps the real suffix', async () => {
  const phrase = '29 euros'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'pricing', id: 'pricing' },
        element('h2', {}, 'Pricing'),
        element(
          'p',
          {},
          'Plan A costs ',
          element('strong', {}, `${phrase} `),
          element('span', {}, '   '),
          'per seat.',
        ),
      ),
    ]),
  )
  const paragraph = first.sections[0].children[1]
  const strong = paragraph.children[0]
  const space = paragraph.children[1]
  const bold = strong.childNodes[0]
  const gap = space.childNodes[0]
  if (!(bold instanceof TextNode) || !(gap instanceof TextNode)) throw new Error('missing text')
  selectAcross(first.deck, bold, 0, gap, 2)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target as {
    quote?: { exact?: string; prefix?: string; suffix?: string }
  }
  expect(target?.quote?.exact).toBe(phrase)
  expect(target?.quote?.suffix?.includes('per seat')).toBe(true)
  expect(target?.quote?.suffix?.includes('Plan A')).toBe(false)
  expect(target?.quote?.suffix?.includes('Pricing')).toBe(false)
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'copy', id: 'copy' },
        element('h2', {}, 'Pricing'),
        element(
          'p',
          {},
          'Plan A costs ',
          element('strong', {}, `${phrase} `),
          element('span', {}, '   '),
          'per seat.',
        ),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'pricing', id: 'pricing' },
        element('h2', {}, 'Pricing'),
        element(
          'p',
          {},
          'Plan A costs ',
          element('strong', {}, `${phrase} `),
          element('span', {}, '   '),
          'per seat.',
        ),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
})

test('a whitespace element boundary distinguishes the original quote from an inserted copy', async () => {
  const slide = (price: string, unit: string) =>
    element(
      'section',
      { class: 'slide active' },
      element('h2', {}, 'Pricing'),
      element(
        'p',
        {},
        'Plan A costs ',
        element('strong', {}, `${price} `),
        element('span', {}, '   '),
        ` ${unit}`,
      ),
    )
  const first = await mount(deckDocument([slide('29 euros', 'per seat.')]))
  const [strong, gap] = first.sections[0].children[1].children
  const bold = strong.childNodes[0]
  if (!(bold instanceof TextNode)) throw new Error('missing text')
  selectAcross(first.deck, bold, 0, gap, 0)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  const inserted = await mount(deckDocument([slide('29 euros', 'per team.'), slide('29 euros', 'per seat.')]))
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'quote', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'quote', state: 'anchored', index: 2 },
  ])
  const removed = await mount(deckDocument([slide('29 euros', 'per team.'), slide('39 euros', 'per seat.')]))
  send(removed.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'quote', target }] })
  expect(messages(removed.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'quote', state: 'orphaned' },
  ])
})

test('a keyed inline quote still anchors when a matching slide is inserted', async () => {
  const phrase = '29 euros'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'pricing', id: 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs ', element('strong', {}, phrase), ' per seat.'),
      ),
    ]),
  )
  const strong = first.sections[0].children[1].children[0]
  if (strong.tagName !== 'STRONG') throw new Error(`expected strong, got ${strong.tagName}`)
  const node = strong.childNodes[0]
  if (!(node instanceof TextNode)) throw new Error('missing bold text')
  select(first.deck, node, 0, node.nodeValue.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target as {
    quote?: { exact?: string; prefix?: string; suffix?: string }
  }
  expect(target?.quote?.exact).toBe(phrase)
  expect(target?.quote?.prefix?.includes('Plan A costs')).toBe(true)
  expect(target?.quote?.suffix?.includes('per seat')).toBe(true)
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'copy', id: 'copy' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs ', element('strong', {}, phrase), ' per seat.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'pricing', id: 'pricing' },
        element('h2', {}, 'Pricing'),
        element('p', {}, 'Plan A costs ', element('strong', {}, phrase), ' per seat.'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement?.parentElement).toBe(inserted.sections[1])
})

test('a selection ending on the next slide does not store the current slide as suffix', async () => {
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'plan' },
        element('h2', {}, 'Plan'),
        element('p', {}, 'Plan A.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'next' },
        element('h2', {}, 'Next steps'),
        element('p', {}, 'Hire and ship.'),
      ),
    ]),
  )
  const paragraph = first.sections[0].children[1]
  const text = paragraph.childNodes[0]
  if (!(text instanceof TextNode)) throw new Error('missing text')
  selectAcross(first.deck, text, 0, first.sections[1], 0)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target as {
    quote?: { exact?: string; prefix?: string; suffix?: string }
  }
  expect(target?.quote?.exact).toBe('Plan A.')
  expect(target?.quote?.suffix ?? '').toBe('')
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'gap' },
        element('h2', {}, 'Gap'),
        element('p', {}, 'Spacer'),
      ),
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'plan' },
        element('h2', {}, 'Plan'),
        element('p', {}, 'Plan A.'),
      ),
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'next' },
        element('h2', {}, 'Next steps'),
        element('p', {}, 'Hire and ship.'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
})

test('an overlapping exact copy is still found after a leading insert', async () => {
  const phrase = 'very very'
  const first = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'words' },
        element('h2', {}, 'Words'),
        element('p', {}, 'very very very'),
      ),
    ]),
  )
  const node = findText(first.doc, 'very very very')
  const start = node.nodeValue.lastIndexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const inserted = await mount(
    deckDocument([
      element(
        'section',
        { class: 'slide', 'data-forge-slide': 'gap' },
        element('h2', {}, 'Gap'),
        element('p', {}, 'Spacer'),
      ),
      element(
        'section',
        { class: 'slide active', 'data-forge-slide': 'words' },
        element('h2', {}, 'Words'),
        element('p', {}, 'very very very'),
      ),
    ]),
  )
  send(inserted.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(inserted.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'h1', state: 'anchored', index: 2 },
  ])
  const range = inserted.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startOffset).toBe(start)
})

test('a quote check does not land on a different passage', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }, element('p', {}, 'Say hello there')),
    element('section', { class: 'slide' }, element('p', {}, 'Then hello again')),
  ])
  const room = await mount(doc, { hash: true })
  send(room.guest, {
    forge: 1,
    type: 'highlight',
    anchors: [
      {
        handle: 'quote',
        target: {
          path: 'index.html',
          quote: { type: 'TextQuoteSelector', exact: 'hello', prefix: 'Say ', suffix: ' there' },
        },
      },
    ],
  })
  const range = room.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe('hello')
  expect(range?.startContainer.parentElement?.parentElement).toBe(room.sections[0])
})

test('ignores a selection longer than 1000 characters and a target on another document', async () => {
  const doc = deckDocument([element('section', { class: 'slide active' }, element('p', {}, 'Short'))])
  const room = await mount(doc)
  const node = findText(room.doc, 'Short')
  node.nodeValue = 'x'.repeat(1001)
  select(room.deck, node, 0, 1001)
  room.doc.dispatch('selectionchange')
  expect(messages(room.parent, 'selection').at(-1)?.target).toBeNull()
  send(room.guest, {
    forge: 1,
    type: 'highlight',
    anchors: [{ handle: 'other', target: { path: 'other.html', quote: { exact: 'Short' } } }],
  })
  expect(messages(room.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'other', state: 'elsewhere' }])
})

test('rejects unloaded and cross-artefact frames, then reports valid navigations and disconnects the old observer', async () => {
  const doc = deckDocument([element('section', { id: 'intro' }, 'Text')])
  const room = await mount(doc, {
    beforeLoad: (guest, deck, frame) => {
      send(guest, { forge: 1, type: 'highlight', anchors: [] })
      send(guest, { forge: 1, type: 'clear' })
      send(guest, { forge: 1, type: 'goto', anchor: 'intro' })
      frame.contentDocument = null
      deck.location.href = `${readOrigin}/a/other/index.html`
    },
  })
  expect(messages(room.parent, 'ready')).toHaveLength(0)
  expect(room.sections[0]?.scrolled).toBe(false)
  room.frame.contentDocument = doc
  await Promise.all(room.frame.dispatch('load'))
  expect(messages(room.parent, 'ready')).toHaveLength(0)
  room.deck.location.href = `${readOrigin}/a/deck/folder/hello%20world.html`
  await Promise.all(room.frame.dispatch('load'))
  expect(messages(room.parent, 'ready').at(-1)?.path).toBe('folder/hello world.html')
  expect(doc.observers).toHaveLength(1)
  room.deck.location.href = `${readOrigin}/a/deck/folder/%5Cbad.html`
  await Promise.all(room.frame.dispatch('load'))
  expect(messages(room.parent, 'ready').at(-1)?.path).toBe('index.html')
  expect(doc.observers).toHaveLength(1)
  room.deck.location.href = `${readOrigin}/a/deck/%E0%A4%A`
  await Promise.all(room.frame.dispatch('load'))
  expect(messages(room.parent, 'ready').at(-1)?.path).toBe('index.html')
})

test('reports an ordinary page and ignores malformed or unauthorised commands', async () => {
  const room = await mount(deckDocument([element('p', { 'aria-label': 'Introduction' }, 'Hello')]))
  expect(messages(room.parent, 'ready')[0]).toMatchObject({
    slides: [],
    anchors: [],
    drivable: false,
    keyed: false,
  })
  const initial = room.parent.messages.length
  for (const data of [
    null,
    { type: 'goto', anchor: 'intro' },
    { forge: 2, type: 'goto', anchor: 'intro' },
    { forge: 1, type: 'goto' },
    { forge: 1, type: 'goto', anchor: '' },
    { forge: 1, type: 'goto', anchor: 'x'.repeat(513) },
    { forge: 1, type: 'goto', anchor: 1 },
    { forge: 1, type: 'goto', anchor: 'intro', index: 1 },
    { forge: 1, type: 'unknown' },
    { forge: 1, type: 'highlight', anchors: 'invalid' },
    { forge: 1, type: 'highlight', anchors: new Array(2001).fill(null) },
    { forge: 1, type: 'clear', handles: 'invalid' },
    { forge: 1, type: 'clear', handles: new Array(2001).fill('x') },
  ])
    send(room.guest, data)
  expect(room.parent.messages).toHaveLength(initial)
})

test('validates navigation on a drivable keyed deck without changing slides for rejected commands', async () => {
  const doc = deckDocument([
    element('section', { 'data-forge-slide': 'one' }, 'First'),
    element('section', { 'data-forge-slide': 'two' }, 'Second'),
  ])
  const room = await mount(doc, { reveal: true })
  const initial = messages(room.parent, 'slide').length
  for (const fields of [
    { anchor: 'one' },
    { index: 0 },
    { index: 3 },
    { index: 1.5 },
    { index: '2' },
    { key: '' },
    { key: 4 },
    { key: 'x'.repeat(101) },
    { key: 'missing' },
    { index: 2, key: 'two' },
  ])
    send(room.guest, { forge: 1, type: 'goto', ...fields })
  expect(messages(room.parent, 'slide')).toHaveLength(initial)
  expect(room.deck.Reveal?.getCurrentSlide()).toBe(room.sections[0])
  send(room.guest, { forge: 1, type: 'goto', key: 'two' })
  expect(room.deck.Reveal?.getCurrentSlide()).toBe(room.sections[1])
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2, key: 'two' })
})

test('starts from an existing slash hash and follows numeric navigation', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide' }, 'First'),
    element('section', { class: 'slide' }, 'Second'),
  ])
  const room = await mount(doc, {
    beforeLoad: (_guest, deck) => {
      deck.location.hash = '#/2'
    },
  })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: true })
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
  send(room.guest, { forge: 1, type: 'goto', index: 1 })
  expect(room.deck.location.hash).toBe('#/1')
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)
})

test('paints and selectively clears highlights without the CSS Highlight API', async () => {
  const first = element('p', {}, 'First passage')
  const second = element('p', {}, 'Second passage')
  const room = await mount(deckDocument([element('section', { id: 'page' }, first, second)]))
  Object.assign(room.deck, { Highlight: undefined })
  send(room.guest, {
    forge: 1,
    type: 'highlight',
    anchors: [
      { handle: 'first', target: { quote: { exact: 'First passage' } } },
      { handle: 'second', target: { quote: { exact: 'Second passage' } } },
    ],
    focus: 'second',
  })
  expect(messages(room.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'first', state: 'anchored' },
    { handle: 'second', state: 'anchored' },
  ])
  expect(first.getAttribute('data-forge-highlight')).toBe('')
  expect(second.getAttribute('data-forge-highlight')).toBe('')
  expect(second.scrolled).toBe(true)
  expect(room.doc.getElementById('forge-guest-highlight')).not.toBeNull()
  send(room.guest, { forge: 1, type: 'clear', handles: ['first', 2] })
  expect(first.getAttribute('data-forge-highlight')).toBeNull()
  expect(second.getAttribute('data-forge-highlight')).toBe('')
  send(room.guest, { forge: 1, type: 'clear' })
  expect(second.getAttribute('data-forge-highlight')).toBeNull()
})

test('invalid highlight entries cannot keep stale paint and do not block valid anchors', async () => {
  const room = await mount(
    deckDocument([element('section', { id: 'page' }, element('p', {}, 'Visible text'))]),
  )
  const valid = { quote: { exact: 'Visible text' } }
  send(room.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'old', target: valid }] })
  expect(room.deck.CSS.highlights.get('forge-guest')?.ranges[0]?.toString()).toBe('Visible text')
  const circular: { self?: unknown } = {}
  circular.self = circular
  send(room.guest, {
    forge: 1,
    type: 'highlight',
    anchors: [
      null,
      { handle: '' },
      { handle: 'x'.repeat(201), target: valid },
      { handle: 'old', target: null },
      { handle: 'circular', target: circular },
      { handle: 'large', target: { text: 'x'.repeat(4097) } },
      { handle: 'elsewhere', target: { path: 'other.html' } },
      { handle: 'missing', target: { quote: { exact: 'Missing text' } } },
      { handle: 'new', target: valid },
    ],
    focus: 'missing',
  })
  expect(messages(room.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'old', state: 'orphaned' },
    { handle: 'circular', state: 'orphaned' },
    { handle: 'large', state: 'orphaned' },
    { handle: 'elsewhere', state: 'elsewhere' },
    { handle: 'missing', state: 'orphaned' },
    { handle: 'new', state: 'anchored' },
  ])
  expect(room.deck.CSS.highlights.get('forge-guest')?.ranges).toHaveLength(1)
  send(room.guest, { forge: 1, type: 'clear', handles: ['new'] })
  expect(room.deck.CSS.highlights.get('forge-guest')).toBeUndefined()
})

test('navigates within the artefact while keeping invalid paths on the entry document', async () => {
  const room = await mount(deckDocument([element('p', {}, 'Content')]))
  for (const [url, expected] of [
    ['folder/other.html', 'folder/other.html'],
    ['%2Fleading', 'index.html'],
    ['trailing%2F', 'index.html'],
    ['double%2F%2Fslash', 'index.html'],
    ['hidden%2F.secret', 'index.html'],
    ['control%00name', 'index.html'],
    ['x'.repeat(513), 'index.html'],
  ]) {
    room.deck.location.href = `${readOrigin}/a/deck/${url}`
    await Promise.all(room.frame.dispatch('load'))
    expect(messages(room.parent, 'ready').at(-1)?.path).toBe(expected)
  }
  send(room.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'old', target: {} }] })
  expect(messages(room.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'old', state: 'anchored' }])
  room.deck.location.href = `${readOrigin}/a/deck/another.html`
  await Promise.all(room.frame.dispatch('load'))
  send(room.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'old', target: {} }] })
  expect(messages(room.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'old', state: 'elsewhere' }])
})

test('tracks Reveal change notifications and tolerates optional API methods being absent', async () => {
  const doc = deckDocument([
    element('section', { 'aria-label': 'First slide' }, 'One'),
    element('section', { 'aria-label': 'Second slide' }, 'Two'),
  ])
  let changed = () => {}
  const room = await mount(doc, {
    reveal: true,
    beforeLoad: (_guest, deck) => {
      if (!deck.Reveal) throw new Error('missing Reveal')
      deck.Reveal.on = (_event, listener) => {
        changed = listener
      }
      Object.assign(deck.Reveal, { getIndices: undefined, getCurrentSlide: undefined })
    },
  })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({
    drivable: true,
    slides: [
      { index: 1, title: 'First slide' },
      { index: 2, title: 'Second slide' },
    ],
  })
  expect(messages(room.parent, 'slide')).toHaveLength(0)
  room.sections[1]?.setAttribute('aria-current', 'true')
  changed()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
  room.sections[1]?.setAttribute('aria-current', 'false')
  room.deck.location.hash = '#1'
  changed()
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(1)
})

test('reports selection changes on a page and clears the target when the selection collapses', async () => {
  const room = await mount(deckDocument([element('p', {}, 'A passage for comments')]))
  const text = findText(room.doc, 'A passage for comments')
  select(room.deck, text, 2, 9)
  room.doc.dispatch('selectionchange')
  expect(messages(room.parent, 'selection').at(-1)?.target).toMatchObject({
    path: 'index.html',
    quote: { exact: 'passage', prefix: 'A ', suffix: ' for comments' },
  })
  select(room.deck, text, 9, 9)
  room.doc.dispatch('selectionchange')
  expect(messages(room.parent, 'selection').at(-1)?.target).toBeNull()
  room.deck.selection = null
  room.doc.dispatch('selectionchange')
  expect(messages(room.parent, 'selection').at(-1)?.target).toBeNull()
})

test('resolves element and slide targets while rejecting missing or mismatched selectors', async () => {
  const paragraph = element('p', {}, 'Commented text')
  const room = await mount(
    deckDocument([
      element('section', { 'data-forge-slide': 'one', class: 'active' }, paragraph),
      element('section', { 'data-forge-slide': 'two' }, 'Second slide'),
    ]),
  )
  send(room.guest, {
    forge: 1,
    type: 'highlight',
    anchors: [
      {
        handle: 'element',
        target: {
          slide: { key: 'one' },
          element: { type: 'CssSelector', value: 'body > section:nth-of-type(1) > p:nth-of-type(1)' },
        },
      },
      { handle: 'slide', target: { slide: { key: 'two' } } },
      { handle: 'missing-slide', target: { slide: { key: 'gone' } } },
      { handle: 'invalid-index', target: { slide: { index: 0 } } },
      { handle: 'missing-element', target: { element: { type: 'CssSelector', value: '#gone' } } },
      {
        handle: 'out-of-scope',
        target: {
          slide: { key: 'two' },
          element: { type: 'CssSelector', value: 'body > section:nth-of-type(1) > p:nth-of-type(1)' },
        },
      },
      { handle: 'empty-quote', target: { quote: { exact: '  ' } } },
    ],
    focus: 'slide',
  })
  expect(messages(room.parent, 'anchored').at(-1)?.results).toEqual([
    { handle: 'element', state: 'anchored', index: 1 },
    { handle: 'slide', state: 'anchored', index: 2 },
    { handle: 'missing-slide', state: 'orphaned' },
    { handle: 'invalid-index', state: 'orphaned' },
    { handle: 'missing-element', state: 'orphaned' },
    { handle: 'out-of-scope', state: 'orphaned' },
    { handle: 'empty-quote', state: 'orphaned' },
  ])
  expect(room.sections[1]?.scrolled).toBe(true)
  expect(room.deck.CSS.highlights.get('forge-guest')?.ranges.map((range) => range.toString())).toEqual([
    'Commented text',
    'Second slide',
  ])
})

test('retains existing selection on a prevented selection start, but permits a new pointer selection', async () => {
  const room = await mount(
    deckDocument([element('section', { class: 'slide active' }, element('p', {}, 'Text to select'))]),
  )
  const text = findText(room.doc, 'Text to select')
  select(room.deck, text, 0, 4)
  room.deck.dispatch('pointerdown')
  room.deck.dispatch('selectstart', { defaultPrevented: true })
  let prevented = false
  const click = {
    detail: 1,
    preventDefault() {
      prevented = true
    },
    stopImmediatePropagation() {},
  }
  room.deck.dispatch('click', click)
  expect(prevented).toBe(false)
  room.deck.dispatch('pointerdown')
  room.deck.dispatch('selectstart', { defaultPrevented: false })
  select(room.deck, text, 0, 7)
  room.doc.dispatch('selectionchange')
  room.deck.dispatch('click', click)
  expect(prevented).toBe(true)
  expect(messages(room.parent, 'selection').at(-1)?.target).toMatchObject({ quote: { exact: 'Text to' } })
})

test('on a page, a passage follows its moved section and is orphaned when gone, even with a copy left', async () => {
  const phrase = 'stays on schedule'
  const north = () =>
    element(
      'section',
      { id: 'north' },
      element('h2', {}, 'North'),
      element('p', {}, `On the north crossing, the ferry ${phrase} for the spring survey of the estuary.`),
    )
  const southText = `On the south crossing, the ferry ${phrase} for the autumn survey of the estuary.`
  const south = (text: string) =>
    element('section', { id: 'south' }, element('h2', {}, 'South'), element('p', {}, text))
  const first = await mount(deckDocument([north(), south(southText)]))
  expect(messages(first.parent, 'ready')[0]).toMatchObject({ slides: [] })
  const node = findText(first.doc, southText)
  const start = node.nodeValue.indexOf(phrase)
  select(first.deck, node, start, start + phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  expect(target).not.toHaveProperty('slide')
  const moved = await mount(deckDocument([element('p', {}, 'Intro'), south(southText), north()]))
  send(moved.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(moved.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'anchored' }])
  const range = moved.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.toString()).toBe(phrase)
  expect(range?.startContainer.parentElement?.parentElement?.id).toBe('south')
  const gone = await mount(deckDocument([south('The south crossing is closed.'), north()]))
  send(gone.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(gone.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'orphaned' }])
  expect(gone.deck.CSS.highlights.get('forge-guest')).toBeUndefined()
})

test('on a page, a removed section whose whole text was selected does not land on an identical one', async () => {
  const phrase = 'Stay on schedule'
  const page = (sections: string[]) =>
    deckDocument(
      sections.flatMap((id) => [
        element('h2', {}, `Heading ${id}`),
        element('section', { id }, element('p', {}, phrase)),
      ]),
    )
  const first = await mount(page(['first', 'second']))
  const node = findText(first.doc, phrase)
  select(first.deck, node, 0, phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  const gone = await mount(page(['second']))
  send(gone.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(gone.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'orphaned' }])
})

test('quote context never splits a surrogate pair', async () => {
  const text = `😀${'x'.repeat(30)} Review this. ${'y'.repeat(30)}😀`
  const room = await mount(deckDocument([element('p', {}, text)]))
  const node = findText(room.doc, text)
  const start = node.nodeValue.indexOf('Review this.')
  select(room.deck, node, start, start + 'Review this.'.length)
  room.doc.dispatch('selectionchange')
  const target = messages(room.parent, 'selection').at(-1)?.target as {
    quote: { prefix: string; suffix: string }
  }
  expect(target.quote.prefix).toBe(`${'x'.repeat(30)} `)
  expect(target.quote.suffix).toBe(` ${'y'.repeat(30)}`)
  expect(target.quote.prefix.isWellFormed() && target.quote.suffix.isWellFormed()).toBe(true)
})

test('on a page, a passage stays in its id section when sections holding the same phrase swap', async () => {
  const phrase = 'Stay on schedule'
  const page = (ids: string[]) =>
    deckDocument(ids.map((id) => element('section', { id }, element('p', {}, phrase))))
  const first = await mount(page(['first', 'second']))
  const node = textNodes(first.doc.body).filter((item) => item.nodeValue === phrase)[1]
  if (!node) throw new Error('missing second copy')
  select(first.deck, node, 0, phrase.length)
  first.doc.dispatch('selectionchange')
  const target = messages(first.parent, 'selection').at(-1)?.target
  if (!target || typeof target !== 'object') throw new Error('missing selection target')
  // The context stays inside #second, which holds nothing but the phrase.
  expect(target).toMatchObject({ element: { value: '#second > p:nth-of-type(1)' }, quote: { exact: phrase } })
  expect(target).not.toHaveProperty('quote.prefix')
  expect(target).not.toHaveProperty('quote.suffix')
  const swapped = await mount(page(['second', 'first']))
  send(swapped.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
  expect(messages(swapped.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'anchored' }])
  const range = swapped.deck.CSS.highlights.get('forge-guest')?.ranges[0]
  expect(range?.startContainer.parentElement?.parentElement?.id).toBe('second')
})

test('on a page, deleting the commented copy orphans it although an identical copy stays in the section', async () => {
  const phrase = 'Stay on schedule'
  const plan = (copies: number) =>
    deckDocument([
      element('section', { id: 'plan' }, ...Array.from({ length: copies }, () => element('p', {}, phrase))),
    ])
  for (const selected of [0, 1]) {
    const first = await mount(plan(2))
    const node = textNodes(first.doc.body).filter((item) => item.nodeValue === phrase)[selected]
    if (!node) throw new Error('missing copy')
    select(first.deck, node, 0, phrase.length)
    first.doc.dispatch('selectionchange')
    const target = messages(first.parent, 'selection').at(-1)?.target
    if (!target || typeof target !== 'object') throw new Error('missing selection target')
    const kept = await mount(plan(2))
    send(kept.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
    expect(messages(kept.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'anchored' }])
    const left = await mount(plan(1))
    send(left.guest, { forge: 1, type: 'highlight', anchors: [{ handle: 'h1', target }] })
    expect(messages(left.parent, 'anchored').at(-1)?.results).toEqual([{ handle: 'h1', state: 'orphaned' }])
    expect(left.deck.CSS.highlights.get('forge-guest')).toBeUndefined()
  }
})
