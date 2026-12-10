import { expect, test } from 'bun:test'
import { guestScript } from '../src/reading-room/guest-script.ts'
import { readyWire } from '../src/reading-room/wire.ts'

const manageOrigin = 'https://manage.forge.example'
const readOrigin = 'https://read.forge.example'
const entry = `${readOrigin}/a/deck/index.html`
const ready = new Function(`${readyWire}; return ready`)() as (
  event: { data: unknown; source: unknown; origin: string },
  origin: string,
  source: unknown,
) => boolean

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
    if (name === 'class' || name === 'aria-current' || name === 'inert') this.ownerDocument?.notify()
  }
  removeAttribute(name: string) {
    delete this.attributes[name]
    if (name === 'inert' || name === 'aria-current') this.ownerDocument?.notify()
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
  reloads = 0
  location: { href: string; origin: string; pathname: string; hash: string; reload: () => void }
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
  Highlight = HighlightSet
  performanceReads = 0
  performance = {
    getEntriesByType: (
      _type: string,
    ): Array<{ serverTiming: Array<{ name: string; description: string }> }> => [],
  }
  getComputedStyle() {
    return { position: 'static', scrollBehavior: 'auto' }
  }
  constructor(document = new DocumentNode()) {
    this.document = document
    this.parent = this
    document.defaultView = this
    const url = new URL(entry)
    this.location = {
      href: url.href,
      origin: url.origin,
      pathname: url.pathname,
      hash: '',
      reload: () => {
        this.reloads++
      },
    }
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

function followHash(win: WindowNode, sections: ElementNode[], marker = 'active', slashOnly = false) {
  win.addEventListener('hashchange', () => {
    if (slashOnly && !/^#\/\d+$/.test(win.location.hash)) return
    const value = win.location.hash.startsWith('#') ? decodeURIComponent(win.location.hash.slice(1)) : ''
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
    live?: boolean
    receipt?: string
    page?: string | null
    slashOnly?: boolean
  } = {},
) {
  const sections = doc.body.children.filter((child) => child.tagName === 'SECTION')
  const deck = new WindowNode(doc)
  const receipt = options.receipt
  if (receipt !== undefined) {
    deck.performance.getEntriesByType = () => {
      deck.performanceReads++
      const serverTiming = [{ name: 'forge-revision', description: receipt }]
      if (options.page !== null)
        serverTiming.push({ name: 'forge-page', description: options.page ?? 'index.html' })
      return [{ serverTiming }]
    }
  }
  if (options.hash) followHash(deck, sections, options.marker, options.slashOnly)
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
    dataset: {
      manageOrigin,
      path: 'index.html',
      revision: '4',
      slideClasses: options.classes ?? '',
      live: options.live ? '1' : '',
    },
    replaceChildren: (...nodes: ElementNode[]) => {
      root.childNodes = []
      for (const node of nodes) root.append(node)
    },
  })
  const run = new Function('window', 'document', 'MutationObserver', guestScript) as (
    window: WindowNode,
    document: DocumentNode,
    observer: typeof Observer,
  ) => void
  run(guest, guestDoc, Observer)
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
  const room = await mount(doc, { hash: true, classes: 'present', marker: 'present' })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: true, keyed: false })
  expect(messages(room.parent, 'slide')[0]).toMatchObject({ index: 1 })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(['#two', '#2', '#/2']).toContain(room.deck.location.hash)
  expect(room.sections[1]?.classList.contains('present')).toBe(true)
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
  send(room.guest, { forge: 1, type: 'goto', index: 1 }, 'https://evil.example')
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
  send(room.guest, { forge: 1, type: 'goto', index: 1 }, manageOrigin, room.deck)
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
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

test('explicit hash IDs preserve Unicode and percent and confirm only activation', async () => {
  const sections = [
    element('section', { id: 'départ', class: 'slide active' }),
    element('section', { id: '50% fini', class: 'slide' }),
  ]
  const doc = deckDocument(sections)
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-id' }))
  const room = await mount(doc, { live: true, receipt: '19', hash: true })
  const opened = messages(room.parent, 'ready')[0]
  expect(opened).toMatchObject({ liveReady: true, revision: 19, drivable: true })
  expect(opened.document).toMatch(/^[a-f0-9]{32}$/)
  expect(messages(room.parent, 'live-position')[0]).toMatchObject({ index: 1, request: 0 })
  send(room.guest, { forge: 1, type: 'goto', index: 2, document: opened.document, revision: 19, request: 1 })
  expect(room.deck.location.hash).toBe('#50%25%20fini')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 2, request: 1 })
  send(room.guest, { forge: 1, type: 'goto', index: 1, document: opened.document, revision: 19, request: 2 })
  expect(room.deck.location.hash).toBe('#d%C3%A9part')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 1, request: 2 })
})

test('explicit activation rejects ambiguous signals and stale requests or documents', async () => {
  const sections = [
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ]
  const doc = deckDocument(sections)
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '5' })
  const opened = messages(room.parent, 'ready')[0]
  expect(messages(room.parent, 'live-position')).toHaveLength(0)
  const goto = (index: number, request: number, document = opened.document, revision = 5) =>
    send(room.guest, { forge: 1, type: 'goto', index, request, document, revision })
  goto(2, 1)
  goto(3, 2)
  goto(1, 1)
  goto(1, 3, 'wrong')
  goto(1, 3, opened.document, 4)
  expect(room.deck.location.hash).toBe('#3')
  sections[0].classList.remove('active')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 2, request: 0 })
  sections[1].classList.remove('active')
  expect(messages(room.parent, 'live-position')).toHaveLength(1)
  sections[2].classList.add('active')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 3, request: 2 })
  room.deck.dispatch('pagehide')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 0, request: 2 })
  goto(1, 4)
  expect(room.deck.location.hash).toBe('#3')
})

test('explicit navigation without a receipt never probes or accepts a legacy goto', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-slash-index' }))
  const room = await mount(doc, { live: true, hash: true })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ liveReady: false, drivable: false })
  expect(room.deck.location.hash).toBe('')
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.location.hash).toBe('')
  expect(messages(room.parent, 'live-position')).toHaveLength(0)
})

test('undeclared slash deck uses legacy probe even without an initial fragment', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  const room = await mount(doc, { live: true, hash: true, slashOnly: true, receipt: '5' })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ revision: 4, drivable: true })
  expect(messages(room.parent, 'ready')[0]).not.toHaveProperty('document')
  expect(room.deck.performanceReads).toBe(0)
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.location.hash).toBe('#/2')
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
  expect(messages(room.parent, 'live-position')).toHaveLength(0)
})

test('reading room ignores a live declaration and keeps legacy wire', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { hash: true, receipt: '5' })
  expect(messages(room.parent, 'ready')[0]).not.toHaveProperty('liveReady')
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ revision: 4 })
  expect(room.deck.performanceReads).toBe(0)
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
})

test('duplicate or invalid declarations and duplicate IDs stay on the legacy route', async () => {
  for (const declarations of [['hash-index', 'hash-index'], ['unknown'], ['hash-id']]) {
    const doc = deckDocument([
      element('section', { id: 'same', class: 'slide active' }),
      element('section', { id: 'same', class: 'slide' }),
    ])
    for (const content of declarations)
      doc.head.append(element('meta', { name: 'forge-live-navigation', content }))
    const room = await mount(doc, { live: true, hash: true, receipt: '5' })
    expect(messages(room.parent, 'ready')[0]).not.toHaveProperty('liveReady')
    send(room.guest, { forge: 1, type: 'goto', index: 2 })
    expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
  }
})

test('explicit Reveal confirms its API current slide without markers', async () => {
  const doc = deckDocument([element('section', { class: 'slide' }), element('section', { class: 'slide' })])
  const room = await mount(doc, { live: true, reveal: true, receipt: '12' })
  const opened = messages(room.parent, 'ready')[0]
  expect(opened).toMatchObject({ liveReady: true, revision: 12 })
  send(room.guest, { forge: 1, type: 'goto', index: 2, request: 1, revision: 12, document: opened.document })
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 2, request: 1 })
})

test('an inert slide set reports only an exclusive enabled slide', async () => {
  const sections = [element('section', { class: 'slide' }), element('section', { class: 'slide' })]
  const doc = deckDocument(sections)
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '9' })
  expect(messages(room.parent, 'live-position')).toHaveLength(0)
  sections[1].setAttribute('inert', '')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 1, request: 0 })
})

test('a replaced document invalidates its scope and rejects stale commands', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '6' })
  const old = messages(room.parent, 'ready')[0]
  const nextDoc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  nextDoc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const next = new WindowNode(nextDoc)
  next.performance.getEntriesByType = () => [
    {
      serverTiming: [
        { name: 'forge-revision', description: '7' },
        { name: 'forge-page', description: 'index.html' },
      ],
    },
  ]
  room.frame.contentDocument = nextDoc
  room.frame.contentWindow = next
  await Promise.all(room.frame.dispatch('load'))
  const opened = messages(room.parent, 'ready').slice(-1)[0]
  expect(opened.document).not.toBe(old.document)
  expect(messages(room.parent, 'live-position')).toContainEqual(
    expect.objectContaining({ index: 0, document: old.document }),
  )
  send(room.guest, { forge: 1, type: 'goto', index: 2, request: 1, revision: 6, document: old.document })
  expect(next.location.hash).toBe('')
})

test('an opaque declared deck remains unconfirmed and is not reloaded', async () => {
  const doc = deckDocument([element('section', { class: 'slide' }), element('section', { class: 'slide' })])
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-slash-index' }))
  const room = await mount(doc, { live: true, receipt: '10' })
  const opened = messages(room.parent, 'ready')[0]
  send(room.guest, { forge: 1, type: 'goto', index: 2, request: 1, revision: 10, document: opened.document })
  expect(room.deck.location.hash).toBe('#/2')
  expect(messages(room.parent, 'live-position')).toHaveLength(0)
  expect(room.deck.reloads).toBe(0)
})

test('rapid reversal cannot confirm the old marker while the earlier transition is pending', async () => {
  const sections = [element('section', { class: 'slide active' }), element('section', { class: 'slide' })]
  const doc = deckDocument(sections)
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '13' })
  const opened = messages(room.parent, 'ready')[0]
  const goto = (index: number, request: number) =>
    send(room.guest, { forge: 1, type: 'goto', index, request, revision: 13, document: opened.document })
  goto(2, 1)
  goto(1, 2)
  expect(room.deck.location.hash).toBe('#1')
  expect(messages(room.parent, 'live-position')).toHaveLength(1)
  sections[0].classList.remove('active')
  sections[1].classList.add('active')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 2, request: 0 })
  sections[1].classList.remove('active')
  sections[0].classList.add('active')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 1, request: 2 })
})

test('repeated pending targets are not mistaken for the newest request', async () => {
  const sections = [
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
    element('section', { class: 'slide' }),
    element('section', { class: 'slide' }),
  ]
  const doc = deckDocument(sections)
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '13' })
  const opened = messages(room.parent, 'ready')[0]
  const goto = (index: number, request: number) =>
    send(room.guest, { forge: 1, type: 'goto', index, request, revision: 13, document: opened.document })
  goto(2, 1)
  goto(3, 2)
  goto(2, 3)
  sections[0].classList.remove('active')
  sections[1].classList.add('active')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 2, request: 0 })
  expect(messages(room.parent, 'live-position').some((message) => message.request === 3)).toBe(false)
  goto(4, 4)
  sections[1].classList.remove('active')
  sections[3].classList.add('active')
  expect(messages(room.parent, 'live-position').at(-1)).toMatchObject({ index: 4, request: 4 })
})

test('a scoped goto cannot cross from a replaced live document into legacy routing', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '6' })
  const old = messages(room.parent, 'ready')[0]
  const sections = [element('section', { class: 'slide active' }), element('section', { class: 'slide' })]
  const nextDoc = deckDocument(sections)
  const next = new WindowNode(nextDoc)
  followHash(next, sections, 'active', true)
  room.frame.contentDocument = nextDoc
  room.frame.contentWindow = next
  await Promise.all(room.frame.dispatch('load'))
  expect(messages(room.parent, 'ready').at(-1)).toMatchObject({ drivable: true })
  const originalHash = next.location.hash
  send(room.guest, { forge: 1, type: 'goto', index: 2, document: old.document, revision: 6, request: 1 })
  send(room.guest, { forge: 1, type: 'goto', index: 2, request: undefined })
  send(room.guest, { forge: 1, type: 'goto', index: 2, document: undefined })
  send(room.guest, { forge: 1, type: 'goto', index: 2, revision: undefined })
  expect(next.location.hash).toBe(originalHash)
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(next.location.hash).toBe('#/2')
  expect(messages(room.parent, 'slide').at(-1)).toMatchObject({ index: 2 })
})

test('live ready uses the canonical page receipt rather than the visible URL', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active' }),
    element('section', { class: 'slide' }),
  ])
  doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
  const room = await mount(doc, { live: true, receipt: '6', page: 'chapter%2Fcaf%C3%A9%25.html' })
  expect(room.deck.location.pathname).toBe('/a/deck/index.html')
  expect(messages(room.parent, 'ready')[0]).toMatchObject({
    liveReady: true,
    path: 'chapter/café%.html',
    revision: 6,
  })
})

test('missing or malformed canonical page receipts disable explicit navigation', async () => {
  for (const page of [null, '%', '..%2Fprivate.html']) {
    const doc = deckDocument([
      element('section', { class: 'slide active' }),
      element('section', { class: 'slide' }),
    ])
    doc.head.append(element('meta', { name: 'forge-live-navigation', content: 'hash-index' }))
    const room = await mount(doc, { live: true, receipt: '6', page, hash: true })
    expect(messages(room.parent, 'ready')[0]).toMatchObject({ liveReady: false, drivable: false })
    expect(room.deck.location.hash).toBe('')
    send(room.guest, { forge: 1, type: 'goto', index: 2 })
    expect(room.deck.location.hash).toBe('')
  }
})
