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
  targets = new Map<ElementNode, boolean>()
  constructor(callback: () => void) {
    this.callback = callback
  }
  observe(target: ElementNode, options?: { subtree?: boolean }) {
    this.targets.set(target, options?.subtree === true)
    if (target.ownerDocument && !target.ownerDocument.observers.includes(this))
      target.ownerDocument.observers.push(this)
  }
  disconnect() {
    for (const target of this.targets.keys()) {
      const doc = target.ownerDocument
      if (doc) doc.observers = doc.observers.filter((observer) => observer !== this)
    }
    this.targets.clear()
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
    this.element.ownerDocument?.notify(this.element)
  }
}

class ElementNode extends NodeBase {
  tagName: string
  attributes: Record<string, string>
  id: string
  classList: ClassList
  style = { opacity: '' }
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
    if (name === 'class' || name === 'aria-current') this.ownerDocument?.notify(this)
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
  querySelectorAll(selectors: string) {
    const tags = selectors.split(',').map((selector) => selector.trim().toUpperCase())
    return walk(this)
      .slice(1)
      .filter((node) => tags.includes(node.tagName))
  }

  getBoundingClientRect() {
    const visible = !this.classList.contains('content') || this.classList.contains('visible')
    return {
      top: visible ? 0 : 900,
      left: 0,
      right: 800,
      bottom: visible ? 600 : 1500,
      width: 800,
      height: 600,
    }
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
  animations: Array<{
    playState: string
    playbackRate: number
    currentTime: number
    effect: {
      target?: ElementNode
      getTiming: () => { delay: number }
      getComputedTiming: () => { endTime: number }
    }
    finish: () => void
  }> = []
  getAnimations() {
    return this.animations
  }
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
  notify(source?: ElementNode) {
    for (const observer of [...this.observers]) {
      if (
        !source ||
        [...observer.targets].some(
          ([target, subtree]) => target === source || (subtree && target.contains(source)),
        )
      ) {
        observer.callback()
      }
    }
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
  nativeHashEvent = false
  documentRevision: number | null = 4
  performance = {
    now: () => 0,
    getEntriesByType: (type: string) =>
      type === 'navigation'
        ? [
            {
              serverTiming:
                this.documentRevision === null
                  ? []
                  : [{ name: 'forge-revision', description: String(this.documentRevision) }],
            },
          ]
        : [],
  }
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
  HashChangeEvent = class {
    type: string
    constructor(type: string) {
      this.type = type
    }
  }
  history = {
    state: null,
    replaceState: (_state: unknown, _title: string, url: string) => {
      this.location.href = new URL(url, this.location.href).href
    },
  }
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
        this.nativeHashEvent = true
        this.dispatch('hashchange')
        this.nativeHashEvent = false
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
  dispatchEvent(event: { type: string }) {
    this.dispatch(event.type)
    return true
  }
  getComputedStyle() {
    return { position: 'static', display: 'block', visibility: 'visible', opacity: '1', transform: 'none' }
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
    presenting?: boolean | 'preview'
    probeClock?: boolean
    prepare?: (deck: WindowNode) => void
  } = {},
) {
  const sections = doc.body.children.filter((child) => child.tagName === 'SECTION')
  const deck = new WindowNode(doc)
  options.prepare?.(deck)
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
    dataset: {
      manageOrigin,
      path: 'index.html',
      revision: '4',
      slideClasses: options.classes ?? '',
      presenting: options.presenting === 'preview' ? 'preview' : options.presenting ? '1' : '',
    },
    replaceChildren: (...nodes: ElementNode[]) => {
      root.childNodes = []
      for (const node of nodes) root.append(node)
    },
  })
  let time = 0
  let nextTimer = 0
  const timers = new Map<number, { at: number; callback: () => void }>()
  const schedule = (callback: () => void, delay = 0) => {
    const id = ++nextTimer
    timers.set(id, { at: time + delay, callback })
    return id
  }
  const cancel = (id: number) => timers.delete(id)
  let guestReloads = 0
  Object.assign(guest.location, {
    reload: () => {
      guestReloads++
    },
  })
  Object.assign(guest, { setTimeout: schedule, clearTimeout: cancel })
  Object.assign(deck, { setTimeout: schedule, clearTimeout: cancel })
  guest.performance.now = deck.performance.now = () => time
  const run = new Function(
    'window',
    'document',
    'MutationObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'performance',
    'setTimeout',
    'clearTimeout',
    guestScript,
  )
  run(guest, guestDoc, Observer, undefined, undefined, { now: () => time }, schedule, cancel)
  let loaded = false
  const load = Promise.all(frame.dispatch('load')).then(() => {
    loaded = true
  })
  if (options.probeClock) {
    for (let steps = 0; !loaded && steps < 1000; steps++) {
      for (let i = 0; i < 8; i++) await Promise.resolve()
      if (loaded) break
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) throw new Error('frame load is pending without a scheduled timer')
      timers.delete(next[0])
      time = next[1].at
      next[1].callback()
    }
    if (!loaded) throw new Error('frame load did not finish during route probing')
  }
  await load
  return {
    parent,
    guest,
    deck,
    doc,
    sections,
    frame,
    get guestReloads() {
      return guestReloads
    },
    async advance(ms: number) {
      const end = time + ms
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (!next || next[1].at > end) break
        timers.delete(next[0])
        time = next[1].at
        next[1].callback()
        await Promise.resolve()
      }
      time = end
      await Promise.resolve()
    },
  }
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

test.each([
  ['café', '#caf%C3%A9'],
  ['percent%20literal', '#percent%2520literal'],
])('startup-only fragment %s reloads the canonical id before reporting activation', async (id, fragment) => {
  const doc = deckDocument([
    element('section', { class: 'slide shown', id: 'one' }, element('h2', {}, 'One')),
    element('section', { class: 'slide', id }, element('h2', {}, 'Destination')),
  ])
  let reloadHash = ''
  let reload: Promise<unknown[]> | undefined
  const room = await mount(doc, {
    classes: 'shown',
    presenting: true,
    prepare(deck) {
      for (const section of doc.body.children) {
        Object.assign(section, { offsetParent: doc.body, offsetTop: 0, offsetLeft: 0 })
      }
      Object.assign(deck, {
        innerWidth: 800,
        innerHeight: 600,
        getComputedStyle: (section: ElementNode) => ({
          position: 'absolute',
          display: 'block',
          visibility: 'visible',
          opacity: section.classList.contains('shown') ? '1' : '0',
          transform: 'none',
        }),
      })
      deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload() {
          reloadHash = deck.location.hash
          const activated = decodeURIComponent(reloadHash.slice(1))
          const next = deckDocument([
            element('section', { class: 'slide', id: 'one' }, element('h2', {}, 'One')),
            element(
              'section',
              { class: activated === id ? 'slide shown' : 'slide', id },
              element('h2', {}, 'Destination'),
            ),
          ])
          const nextDeck = new WindowNode(next)
          nextDeck.location.href = deck.location.href
          room.frame.contentDocument = next
          room.frame.contentWindow = nextDeck
          reload = Promise.all(room.frame.dispatch('load'))
        },
      })
    },
  })
  if (id === 'café') room.sections[0].classList.remove('shown')
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  if (id === 'café') {
    await room.advance(350)
    expect(reloadHash).toBe('')
    expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
    send(room.guest, { forge: 1, type: 'goto', index: 2 })
    room.sections[0].classList.add('shown')
    await room.advance(1750)
  } else {
    await room.advance(2100)
  }
  await reload
  expect(reloadHash).toBe(fragment)
  expect(room.frame.contentDocument?.body.children[1]?.classList.contains('shown')).toBe(true)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
})

test('a stale hash without activation never emits or acknowledges its target', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide', id: 'one' }, element('h2', {}, 'One')),
    element('section', { class: 'slide', id: 'two' }, element('h2', {}, 'Two')),
  ])
  const room = await mount(doc, {
    presenting: 'preview',
    prepare: (deck) => {
      deck.location.hash = '#two'
    },
  })
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  await room.advance(10000)
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  expect(messages(room.parent, 'preview')).toEqual([])
})

test('a native hash listener activating only descendants reports the new slide without reload', async () => {
  const first = element('div', { class: 'content visible' }, 'One')
  const second = element('div', { class: 'content' }, 'Two')
  const doc = deckDocument([
    element('section', { class: 'slide', id: 'one' }, first),
    element('section', { class: 'slide', id: 'café' }, second),
  ])
  let reloads = 0
  const room = await mount(doc, {
    presenting: true,
    prepare(deck) {
      deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload: () => {
          reloads++
        },
      })
      for (const section of doc.body.children) {
        Object.assign(section, {
          offsetParent: doc.body,
          offsetTop: 0,
          offsetLeft: 0,
          offsetWidth: 800,
          offsetHeight: 600,
        })
        for (const child of section.children) {
          Object.assign(child, {
            offsetParent: section,
            offsetTop: 0,
            offsetLeft: 0,
            offsetWidth: 800,
            offsetHeight: 600,
          })
        }
      }
      Object.assign(doc.body, { offsetWidth: 800, offsetHeight: 600 })
      Object.assign(doc.documentElement, { offsetWidth: 800, offsetHeight: 600 })
      Object.assign(deck, {
        innerWidth: 800,
        innerHeight: 600,
        getComputedStyle: (node: ElementNode) => {
          const hidden = node.classList.contains('content') && !node.classList.contains('visible')
          return {
            position: node.classList.contains('slide') ? 'absolute' : 'static',
            display: 'block',
            visibility: hidden ? 'hidden' : 'visible',
            opacity: hidden ? '0' : '1',
            transform: 'none',
          }
        },
      })
      deck.addEventListener('hashchange', () => {
        if (!deck.nativeHashEvent) return
        const target = decodeURIComponent(deck.location.hash.slice(1))
        const clock = deck as WindowNode & { setTimeout: (callback: () => void, delay: number) => void }
        clock.setTimeout(() => {
          first.classList.toggle('visible', target === 'one')
          second.classList.toggle('visible', target === 'café')
        }, 1100)
      })
    },
  })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(second.classList.contains('visible')).toBe(false)
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  await room.advance(900)
  expect(reloads).toBe(0)
  expect(second.classList.contains('visible')).toBe(false)
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  await room.advance(1100)
  expect(first.classList.contains('visible')).toBe(false)
  expect(second.classList.contains('visible')).toBe(true)
  expect(room.deck.location.hash).toBe('#caf%C3%A9')
  expect(reloads).toBe(0)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
})

test('preview waits for target and finite CSS and scripted changes without animation frames', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
    element('section', { class: 'slide', id: 'three' }, 'Three'),
  ])
  const room = await mount(doc, { hash: true, presenting: 'preview', probeClock: true })
  const entrance = {
    playState: 'running',
    playbackRate: 1,
    currentTime: 0,
    effect: { getTiming: () => ({ delay: 5600 }), getComputedTiming: () => ({ endTime: 6200 }) },
    finish() {
      this.playState = 'finished'
    },
  }
  doc.animations = [entrance]
  const liveDoc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  const live = await mount(liveDoc, { hash: true, presenting: true, probeClock: true })
  const liveEntrance = { ...entrance }
  liveDoc.animations = [liveEntrance]
  send(live.guest, { forge: 1, type: 'goto', index: 2 })
  await live.advance(100)
  expect(liveEntrance.playState).toBe('running')
  send(room.guest, { forge: 1, type: 'goto', index: 3, preview: 1, revision: 4 })
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 2, revision: 4 })
  const clock = room.deck as WindowNode & { setTimeout: (callback: () => void, delay: number) => void }
  clock.setTimeout(() => room.sections[1].classList.add('scripted-entrance'), 100)
  clock.setTimeout(() => {
    entrance.playState = 'finished'
  }, 6200)
  await room.advance(100)
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(room.sections[1].classList.contains('scripted-entrance')).toBe(true)
  await room.advance(50)
  expect(messages(room.parent, 'preview')).toEqual([])
  await room.advance(1000)
  if (entrance.playState === 'running') expect(messages(room.parent, 'preview')).toEqual([])
  await room.advance(10000)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
  expect(messages(room.parent, 'preview')).toEqual([
    { forge: 1, type: 'preview', token: 2, revision: 4, index: 2 },
  ])
})

test('an opaque hash-only deck preserves native navigation and reports preview unavailable', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide', id: 'one' }, element('h2', {}, 'One')),
    element('section', { class: 'slide', id: 'two' }, element('h2', {}, 'Two')),
  ])
  let reloads = 0
  const hashes: string[] = []
  const room = await mount(doc, {
    presenting: 'preview',
    prepare(deck) {
      deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload: () => {
          reloads++
        },
      })
      Object.assign(deck, {
        innerWidth: 800,
        innerHeight: 600,
        getComputedStyle: () => ({
          position: 'absolute',
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          transform: 'none',
        }),
      })
      deck.addEventListener('hashchange', () => hashes.push(deck.location.hash))
    },
  })
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 7, revision: 4 })
  await room.advance(10000)
  expect(hashes).toContain('#two')
  expect(room.deck.location.hash).toBe('#two')
  expect(reloads).toBe(0)
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(messages(room.parent, 'preview-unavailable')).toEqual([
    { forge: 1, type: 'preview-unavailable', token: 7, revision: 4, index: 2 },
  ])
})

async function childRoute(options: { initialHash?: boolean; delay?: number; outgoing?: boolean } = {}) {
  const first = element('div', { class: 'content visible' }, 'One')
  const second = element('div', { class: 'content' }, 'Two')
  const doc = deckDocument([
    element('section', { class: 'slide', id: 'one' }, first),
    element('section', { class: 'slide', id: 'two' }, second),
  ])
  let reloads = 0
  let pending = 0
  const activations: string[] = []
  const room = await mount(doc, {
    presenting: true,
    probeClock: options.initialHash === false,
    prepare(deck) {
      if (options.initialHash !== false) deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload: () => {
          reloads++
        },
      })
      for (const section of doc.body.children) {
        Object.assign(section, {
          offsetParent: doc.body,
          offsetTop: 0,
          offsetLeft: 0,
          offsetWidth: 800,
          offsetHeight: 600,
        })
        for (const child of section.children) {
          Object.assign(child, {
            offsetParent: section,
            offsetTop: 0,
            offsetLeft: 0,
            offsetWidth: 800,
            offsetHeight: 600,
          })
        }
      }
      Object.assign(deck, {
        innerWidth: 800,
        innerHeight: 600,
        getComputedStyle: (node: ElementNode) => {
          const hidden = node.classList.contains('content') && !node.classList.contains('visible')
          return {
            position: node.classList.contains('slide') ? 'absolute' : 'static',
            display: 'block',
            visibility: hidden ? 'hidden' : 'visible',
            opacity: hidden ? '0' : '1',
            transform: 'none',
          }
        },
      })
      deck.addEventListener('hashchange', () => {
        if (!deck.nativeHashEvent) return
        const target = decodeURIComponent(deck.location.hash.slice(1)) || 'one'
        const clock = deck as WindowNode & {
          setTimeout: (callback: () => void, delay: number) => number
          clearTimeout: (id: number) => void
        }
        clock.clearTimeout(pending)
        const activate = () => {
          first.classList.toggle('visible', target === 'one')
          second.classList.toggle('visible', target === 'two')
          activations.push(target)
        }
        if (options.outgoing && target === 'two') {
          const outgoing = {
            playState: 'running',
            playbackRate: 1,
            currentTime: 0,
            effect: {
              target: first,
              getTiming: () => ({ delay: 0 }),
              getComputedTiming: () => ({ endTime: 1900 }),
            },
            finish() {
              this.playState = 'finished'
            },
          }
          doc.animations = [outgoing]
          pending = clock.setTimeout(() => {
            outgoing.playState = 'finished'
            activate()
          }, 1900)
        } else if (options.delay) pending = clock.setTimeout(activate, options.delay)
        else activate()
      })
    },
  })
  return {
    ...room,
    first,
    second,
    activations,
    get reloads() {
      return reloads
    },
  }
}

test('rapid next then back cancels the pending native route and reverts the URL', async () => {
  const room = await childRoute({ delay: 1100 })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  expect(room.deck.location.hash).toBe('#two')
  await room.advance(100)
  send(room.guest, { forge: 1, type: 'goto', index: 1 })
  expect(room.deck.location.hash).toBe('#one')
  await room.advance(2500)
  expect(room.first.classList.contains('visible')).toBe(true)
  expect(room.second.classList.contains('visible')).toBe(false)
  expect(room.activations).not.toContain('two')
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  expect(messages(room.parent, 'slide').filter((message) => message.index === 1)).toEqual([
    { forge: 1, type: 'slide', index: 1 },
    { forge: 1, type: 'slide', index: 1 },
  ])
  expect(room.reloads).toBe(0)
})

test('outgoing-only native animation delays activation without triggering fallback reload', async () => {
  const room = await childRoute({ outgoing: true })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  await room.advance(1700)
  expect(room.reloads).toBe(0)
  expect(room.second.classList.contains('visible')).toBe(false)
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  await room.advance(500)
  expect(room.second.classList.contains('visible')).toBe(true)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
  expect(room.reloads).toBe(0)
})

test('a descendant-only deck without a starting fragment probes its actual native hash route', async () => {
  const room = await childRoute({ initialHash: false, delay: 350 })
  expect(messages(room.parent, 'ready')[0]).toMatchObject({ drivable: true })
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  await room.advance(400)
  expect(room.deck.location.hash).toBe('#two')
  expect(room.second.classList.contains('visible')).toBe(true)
  expect(messages(room.parent, 'slide').at(-1)?.index).toBe(2)
})

test('a fallback loading a newer document revision never labels its slide or preview with the old revision', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide shown', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  let reloaded: Promise<unknown[]> | undefined
  const room = await mount(doc, {
    classes: 'shown',
    presenting: 'preview',
    prepare(deck) {
      deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload() {
          const next = deckDocument([
            element('section', { class: 'slide', id: 'one' }, 'One'),
            element('section', { class: 'slide shown', id: 'two' }, 'Two'),
          ])
          const nextDeck = new WindowNode(next)
          nextDeck.documentRevision = 5
          nextDeck.location.href = deck.location.href
          room.frame.contentDocument = next
          room.frame.contentWindow = nextDeck
          reloaded = Promise.all(room.frame.dispatch('load'))
        },
      })
    },
  })
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  await room.advance(2200)
  expect(reloaded).toBeDefined()
  await reloaded
  await room.advance(10000)
  expect(room.guestReloads).toBe(1)
  expect(messages(room.parent, 'slide').some((message) => message.index === 2)).toBe(false)
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(messages(room.parent, 'ready')).toHaveLength(1)
})

test('a canvas slide cannot attest preview motion without inspecting its pixels', async () => {
  const canvas = element('canvas', {})
  Object.assign(canvas, {
    getContext: () => {
      throw new Error('canvas pixels must not be read')
    },
  })
  const doc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, element('p', {}, 'Visible destination'), canvas),
  ])
  const room = await mount(doc, { hash: true, presenting: 'preview', probeClock: true })
  const liveDoc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element(
      'section',
      { class: 'slide', id: 'two' },
      element('p', {}, 'Visible destination'),
      element('canvas', {}),
    ),
  ])
  const live = await mount(liveDoc, { hash: true, presenting: true, probeClock: true })
  send(live.guest, { forge: 1, type: 'goto', index: 2 })
  await live.advance(10000)
  expect(live.sections[1].classList.contains('active')).toBe(true)
  expect(messages(live.parent, 'slide').at(-1)?.index).toBe(2)
  expect(messages(live.parent, 'preview-unavailable')).toEqual([])
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 9, revision: 4 })
  await room.advance(10000)
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(messages(room.parent, 'preview-unavailable')).toEqual([
    { forge: 1, type: 'preview-unavailable', token: 9, revision: 4, index: 2 },
  ])
})

test('a fallback without document revision proof cannot attest its preview', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide shown', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  let reloaded: Promise<unknown[]> | undefined
  const room = await mount(doc, {
    classes: 'shown',
    presenting: 'preview',
    prepare(deck) {
      deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload() {
          const next = deckDocument([
            element('section', { class: 'slide', id: 'one' }, 'One'),
            element('section', { class: 'slide shown', id: 'two' }, 'Two'),
          ])
          const nextDeck = new WindowNode(next)
          nextDeck.documentRevision = null
          nextDeck.location.href = deck.location.href
          room.frame.contentDocument = next
          room.frame.contentWindow = nextDeck
          reloaded = Promise.all(room.frame.dispatch('load'))
        },
      })
    },
  })
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  await room.advance(2200)
  expect(reloaded).toBeDefined()
  await reloaded
  await room.advance(10000)
  expect(room.guestReloads).toBe(0)
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(messages(room.parent, 'preview-unavailable')).toEqual([
    { forge: 1, type: 'preview-unavailable', token: 1, revision: 4, index: 2 },
  ])
})

test('a preview lease reveals only after attestation and is revoked synchronously on pagehide', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  const room = await mount(doc, { hash: true, presenting: 'preview', probeClock: true })
  expect(room.frame.style.opacity).toBe('0')
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 5 })
  await room.advance(1000)
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview')).toEqual([])
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  expect(room.frame.style.opacity).toBe('0')
  await room.advance(100)
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(room.frame.style.opacity).toBe('0')
  await room.advance(1000)
  expect(messages(room.parent, 'preview')).toEqual([
    { forge: 1, type: 'preview', token: 1, revision: 4, index: 2 },
  ])
  expect(room.frame.style.opacity).toBe('')

  room.deck.dispatch('pagehide')
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview-revoked')).toEqual([
    { forge: 1, type: 'preview-revoked', token: 1, revision: 4, index: 2 },
  ])
  room.deck.dispatch('pagehide')
  expect(messages(room.parent, 'preview-revoked')).toHaveLength(1)
  room.deck.dispatch('pageshow', { persisted: true } as unknown as MessageEventLike)
  await room.advance(1000)
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview')).toHaveLength(1)

  const next = deckDocument([
    element('section', { class: 'slide', id: 'one' }, 'One'),
    element('section', { class: 'slide active', id: 'two' }, 'Two'),
  ])
  const nextDeck = new WindowNode(next)
  nextDeck.location.href = room.deck.location.href
  followHash(nextDeck, next.body.children)
  room.frame.contentDocument = next
  room.frame.contentWindow = nextDeck
  expect(room.frame.style.opacity).toBe('0')
  await Promise.all(room.frame.dispatch('load'))
  await room.advance(1000)
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview')).toHaveLength(1)
  send(room.guest, { forge: 1, type: 'goto', index: 1, preview: 2, revision: 4 })
  expect(room.frame.style.opacity).toBe('0')
  await room.advance(1000)
  expect(messages(room.parent, 'preview').at(-1)).toEqual({
    forge: 1,
    type: 'preview',
    token: 2,
    revision: 4,
    index: 1,
  })
  expect(room.frame.style.opacity).toBe('')
  room.deck.dispatch('pagehide')
  expect(room.frame.style.opacity).toBe('')
  expect(messages(room.parent, 'preview-revoked')).toHaveLength(1)
})

test('a pending startup-only preview stays hidden across fallback until its replacement is attested', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide shown', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  let replacement: WindowNode | undefined
  const room = await mount(doc, {
    classes: 'shown',
    presenting: 'preview',
    prepare(deck) {
      deck.location.hash = '#one'
      Object.assign(deck.location, {
        reload() {
          deck.dispatch('pagehide')
          const next = deckDocument([
            element('section', { class: 'slide', id: 'one' }, 'One'),
            element('section', { class: 'slide shown', id: 'two' }, 'Two'),
          ])
          replacement = new WindowNode(next)
          replacement.location.href = deck.location.href
          room.frame.contentDocument = next
          room.frame.contentWindow = replacement
        },
      })
    },
  })
  expect(room.frame.style.opacity).toBe('0')
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  expect(room.frame.style.opacity).toBe('0')
  await room.advance(2200)
  expect(replacement).toBeDefined()
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview')).toEqual([])
  expect(messages(room.parent, 'preview-revoked')).toEqual([])
  await room.advance(300)
  expect(room.frame.style.opacity).toBe('0')
  await Promise.all(room.frame.dispatch('load'))
  expect(room.frame.style.opacity).toBe('0')
  await room.advance(1000)
  expect(messages(room.parent, 'preview')).toEqual([
    { forge: 1, type: 'preview', token: 1, revision: 4, index: 2 },
  ])
  expect(room.frame.style.opacity).toBe('')
})

test('live presentation never changes the inner iframe opacity', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  const room = await mount(doc, { hash: true, presenting: true, probeClock: true })
  expect(room.frame.style.opacity).toBe('')
  send(room.guest, { forge: 1, type: 'goto', index: 2 })
  await room.advance(1000)
  expect(room.frame.style.opacity).toBe('')
  room.deck.dispatch('pagehide')
  expect(room.frame.style.opacity).toBe('')
  expect(messages(room.parent, 'preview-revoked')).toEqual([])
})

test('a persisted pageshow requires a fresh preview lease before revealing again', async () => {
  const doc = deckDocument([
    element('section', { class: 'slide active', id: 'one' }, 'One'),
    element('section', { class: 'slide', id: 'two' }, 'Two'),
  ])
  const room = await mount(doc, { hash: true, presenting: 'preview', probeClock: true })
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  await room.advance(1000)
  expect(room.frame.style.opacity).toBe('')
  expect(messages(room.parent, 'preview').at(-1)).toMatchObject({ token: 1, revision: 4, index: 2 })

  room.deck.dispatch('pagehide', { persisted: true } as unknown as MessageEventLike)
  room.deck.dispatch('pageshow', { persisted: true } as unknown as MessageEventLike)
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview-revoked')).toEqual([
    { forge: 1, type: 'preview-revoked', token: 1, revision: 4, index: 2 },
  ])
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 1, revision: 4 })
  await room.advance(1000)
  expect(room.frame.style.opacity).toBe('0')
  expect(messages(room.parent, 'preview')).toHaveLength(1)
  send(room.guest, { forge: 1, type: 'goto', index: 2, preview: 2, revision: 4 })
  expect(room.frame.style.opacity).toBe('0')
  await room.advance(1000)
  expect(messages(room.parent, 'preview').at(-1)).toEqual({
    forge: 1,
    type: 'preview',
    token: 2,
    revision: 4,
    index: 2,
  })
  expect(room.frame.style.opacity).toBe('')
})
