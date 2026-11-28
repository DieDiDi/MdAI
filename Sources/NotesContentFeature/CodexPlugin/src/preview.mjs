import { activeDocument } from './editor.mjs'

const textBlockTags = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TD', 'TH', 'PRE'])
const inlineTags = new Set(['STRONG', 'EM', 'S', 'DEL', 'MARK', 'SUB', 'SUP', 'CODE', 'A'])

function textBlock(node, root, sourceLines) {
  if (node.nodeType !== 3) return null
  const block = node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,pre')
  if (!block || !textBlockTags.has(block.tagName) || !root.contains(block) || !block.matches(sourceLines)) return null
  return block
}

function inlineAncestors(node, block) {
  const wrappers = []
  for (let parent = node.parentElement; parent && parent !== block; parent = parent.parentElement) {
    if (parent.tagName === 'SPAN' && block.tagName === 'PRE') continue
    if (!inlineTags.has(parent.tagName)) return null
    wrappers.push(parent)
  }
  return wrappers
}

// Compare the earliest and latest ordered matches of every rendered text node.
// A boundary is writable only when both alignments give the same source offset.
function mapBoundary(block, node, offset, model, startAttr, endAttr) {
  const first = Number(block.getAttribute(startAttr))
  const last = Number(block.getAttribute(endAttr)) - 1
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > model.getLineCount()) return null
  const start = model.getOffsetAt({ lineNumber: first, column: 1 })
  const original = model.getValueInRange({
    startLineNumber: first, startColumn: 1,
    endLineNumber: last, endColumn: model.getLineMaxColumn(last),
  })
  if (original.length > 100_000) return null
  const source = original.replace(/\r\n/g, '\n')
  const walk = block.ownerDocument.createTreeWalker(block, 4)
  const runs = []
  let target = -1
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    if (!text.data) continue
    if (!inlineAncestors(text, block)) return null
    if (text === node) target = runs.length
    runs.push(text.data)
  }
  if (target === -1) return null
  let earliest = 0
  let latest = source.length
  for (let i = 0; i <= target; i++) {
    const match = source.indexOf(runs[i], earliest)
    if (match === -1) return null
    earliest = match + (i === target ? 0 : runs[i].length)
  }
  for (let i = runs.length - 1; i >= target; i--) {
    const match = source.lastIndexOf(runs[i], latest - runs[i].length)
    if (match === -1 || match + runs[i].length > latest) return null
    latest = match
  }
  if (earliest !== latest) return null
  const normalizedOffset = earliest + offset
  const cr = original.includes('\r\n') ? source.slice(0, normalizedOffset).split('\n').length - 1 : 0
  return start + normalizedOffset + cr
}

function mapRange(ctx, root, range, { model }) {
  const { SOURCE_LINE_START: startAttr, SOURCE_LINE_END: endAttr } = ctx.args.DOM_ATTR_NAME
  const attrs = `[${startAttr}][${endAttr}]`
  const startBlock = textBlock(range.startContainer, root, attrs)
  const endBlock = textBlock(range.endContainer, root, attrs)
  if (!startBlock || !endBlock) return null
  const startWrappers = inlineAncestors(range.startContainer, startBlock)
  const endWrappers = inlineAncestors(range.endContainer, endBlock)
  // A partial inline wrapper at just one edge would leave unmatched Markdown delimiters.
  if (!startWrappers || !endWrappers || startWrappers.length !== endWrappers.length ||
      startWrappers.some((wrapper, i) => wrapper !== endWrappers[i])) return null
  const start = mapBoundary(startBlock, range.startContainer, range.startOffset, model, startAttr, endAttr)
  const end = mapBoundary(endBlock, range.endContainer, range.endOffset, model, startAttr, endAttr)
  if (start === null || end === null || end <= start) return null
  return { start, end }
}

export function watchPreviewSelection(ctx, onSelection) {
  let detach
  let attached
  let rendered
  let checked

  function markRendered() {
    rendered = ctx.view.getRenderEnv()
  }

  const prepareRendered = () => {
    const env = ctx.view.getRenderEnv()
    void ctx.lib.vue.nextTick(() => {
      if (ctx.view.getRenderEnv() === env) rendered = env
    })
  }
  ctx.registerHook('VIEW_RENDER', prepareRendered)

  function attach(iframe) {
    const document = iframe.contentDocument
    if (!document || attached === document) return
    detach?.()
    attached = document
    markRendered()
    let timer

    function capture(clear = false) {
      const selected = document.getSelection()
      if (!selected?.rangeCount || selected.isCollapsed) {
        if (clear) onSelection(null)
        return
      }
      const root = ctx.view.getViewDom()
      const range = selected.getRangeAt(0)
      if (!root || root.ownerDocument !== document ||
          !root.contains(range.startContainer) || !root.contains(range.endContainer)) return
      const active = activeDocument(ctx)
      const env = ctx.view.getRenderEnv()
      if (!active || !env?.file || ctx.doc.toUri(env.file) !== active.uri) return
      const text = selected.toString()
      if (!text) return
      const { model, uri } = active
      const revision = model.getVersionId()
      if (checked?.env !== env || checked.model !== model || checked.revision !== revision) {
        checked = { env, model, revision, matches: model.getValue().replace(/\r\n/g, '\n') === env.source }
      }
      const sourceRange = rendered === env && checked.matches ? mapRange(ctx, root, range, active) : null
      onSelection({ uri, revision, text, range: sourceRange })
    }

    function onChange() {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (document.hasFocus()) capture()
      }, 35)
    }

    function onInteraction(event) {
      if (ctx.view.getViewDom()?.contains(event.target)) {
        clearTimeout(timer)
        capture(true)
      }
    }

    document.addEventListener('selectionchange', onChange)
    document.addEventListener('pointerup', onInteraction, true)
    document.addEventListener('keyup', onInteraction, true)
    detach = () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', onChange)
      document.removeEventListener('pointerup', onInteraction, true)
      document.removeEventListener('keyup', onInteraction, true)
    }
  }

  const ready = ({ iframe }) => attach(iframe)
  ctx.registerHook('VIEW_RENDER_IFRAME_READY', ready)
  void ctx.view.getRenderIframe().then(attach)
  return () => {
    ctx.removeHook('VIEW_RENDER_IFRAME_READY', ready)
    ctx.removeHook('VIEW_RENDER', prepareRendered)
    detach?.()
  }
}
