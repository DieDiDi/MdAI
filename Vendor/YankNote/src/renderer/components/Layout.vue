<template>
  <div ref="layout" :class="{layout: true, presentation, electron: isElectron, 'newapp3-edit-mode': editMode}">
    <div class="header" v-show="isElectron">
      <slot name="header"></slot>
    </div>
    <div class="main">
      <div class="left" ref="aside" v-show="showSide">
        <slot name="left"></slot>
        <div class="sash-right" @dblclick="resetSize('right', 'aside')" @mousedown="e => initResize('right', 'aside', 130, 700, e)"></div>
      </div>
      <div class="right" ref="right">
        <div class="right-before">
          <slot name="right-before" />
        </div>
        <div class="content" ref="content">
          <div class="editor" ref="editor" v-show="showEditor">
            <div v-if="editMode" class="sash-left" @dblclick="resetSize('left', 'editor')" @mousedown="initEditorResize"></div>
            <div v-if="editMode" class="newapp3-source-heading">
              <span class="newapp3-source-title">源码</span>
              <span v-if="activeFile" class="newapp3-source-name" :title="activeFile.path">{{ activeFile.title }}</span>
            </div>
            <div class="newapp3-source-body"><slot name="editor"></slot></div>
          </div>
          <div ref="preview" :class="{preview: true, 'preview-hidden': !presentation && !showView}">
            <div v-if="!editMode && showView && showEditor" class="sash-left" @dblclick="resetSize('right', 'editor')" @mousedown="initEditorResize"></div>
            <div class="newapp3-preview-frame">
              <article class="newapp3-live-preview" :class="{'newapp3-preview-card': editMode}">
                <div v-if="editMode" class="newapp3-preview-heading" :title="activeFile?.path">
                  <span class="newapp3-preview-name">{{ activeFile?.title || '预览' }}</span>
                  <span class="newapp3-preview-note">正在编辑</span>
                </div>
                <div class="newapp3-preview-body"><slot name="preview"></slot></div>
              </article>
            </div>
          </div>
          <div class="content-right-side" ref="contentRightSide" v-show="showContentRightSide">
            <div class="sash-left" @dblclick="resetSize('left', 'contentRightSide')" @mousedown="initContentRightSideResize"></div>
            <slot name="content-right-side" />
          </div>
        </div>
        <div class="terminal" ref="terminal" v-show="showXterm">
          <slot name="terminal"></slot>
          <div class="sash-top" @dblclick="resetSize('top', 'terminal')" @mousedown="e => initResize('top', 'terminal', 70, 500, e)"></div>
        </div>
      </div>
    </div>
    <div class="footer" v-show="showFooter">
      <slot name="footer"></slot>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, nextTick, onBeforeUnmount, onMounted, ref, toRefs, watch, watchPostEffect } from 'vue'
import { $args, FLAG_DISABLE_XTERM } from '@fe/support/args'
import { emitResize, setContainerDom, toggleEditor, toggleSide, toggleView, toggleContentRightSide, toggleXterm } from '@fe/services/layout'
import { isElectron } from '@fe/support/env'
import store from '@fe/support/store'
import type { CustomEditor } from '@fe/types'
type PreviewFile = { path: string; title: string }
type EditModeWindow = Window & {
  __newApp3SetEditMode?: (enabled: boolean, files: PreviewFile[], activePath?: string | null) => boolean
}

let resizeOrigin: any = null

export default defineComponent({
  name: 'layout',
  setup () {
    const { showView, showXterm, showSide, showEditor, presentation, showContentRightSide } = toRefs(store.state)

    const layout = ref<HTMLElement | null>(null)
    const aside = ref<HTMLElement | null>(null)
    const right = ref<HTMLElement | null>(null)
    const editor = ref<HTMLElement | null>(null)
    const preview = ref<HTMLElement | null>(null)
    const terminal = ref<HTMLElement | null>(null)
    const content = ref<HTMLElement | null>(null)
    const contentRightSide = ref<HTMLElement | null>(null)
    const editMode = ref(false)
    const activeFile = ref<PreviewFile | null>(null)
    const editWindow = window as EditModeWindow
    const isEmbeddedWorkspace = $args().get('pmaster') === '1' && !$args().get('newapp3-pane')
    let previousComponents: { editor: string; previewer: string } | null = null
    const refs: any = { aside, editor, terminal, contentRightSide }
    const containerRefs = [
      ['layout', layout],
      ['aside', aside],
      ['right', right],
      ['content', content],
      ['editor', editor],
      ['preview', preview],
      ['terminal', terminal],
      ['contentRightSide', contentRightSide],
    ] as const

    function setEditMode (enabled: boolean, files: PreviewFile[], activePath?: string | null) {
      if (!Array.isArray(files)) return false
      const isAbsolute = typeof activePath === 'string' && /^(?:\/|[a-z]:[/\\]|\\\\)/i.test(activePath)
      activeFile.value = enabled === true && isAbsolute
        ? files.find(file => file?.path === activePath) ?? null
        : null
      const useEditMode = activeFile.value !== null
      if (useEditMode && !editMode.value) {
        previousComponents = { editor: store.state.editor, previewer: store.state.previewer }
      }
      editMode.value = useEditMode
      if (!useEditMode && previousComponents) {
        const { editor, previewer } = previousComponents
        previousComponents = null
        const ctx = window.ctx
        if (previewer !== 'default') ctx?.view.switchPreviewer(previewer)
        if (editor !== 'default' && ctx) {
          const doc = store.state.currentFile
          void ctx.editor.getAvailableCustomEditors({ doc }).then((available: CustomEditor[]) => {
            if (!editMode.value && doc === store.state.currentFile && store.state.editor === 'default' &&
              available.some(item => item.name === editor)) ctx.editor.switchEditor(editor)
          })
        }
      }
      return useEditMode
    }

    watch([editMode, showEditor, showView, presentation, () => store.state.editor, () => store.state.previewer], () => {
      if (!editMode.value) return
      if (!showEditor.value) showEditor.value = true
      if (!showView.value) showView.value = true
      if (presentation.value) presentation.value = false
      if (store.state.editor !== 'default') window.ctx?.editor.switchEditor('default')
      if (store.state.previewer !== 'default') window.ctx?.view.switchPreviewer('default')
    }, { flush: 'sync' })

    watch(editMode, () => {
      clearResize()
      if (editor.value) resetSize('right', 'editor')
      void nextTick(fitEditPanes)
    })

    watch(showContentRightSide, () => { void nextTick(fitEditPanes) })

    function resizeOutOfRange (ref: string, outOfRange: null | 'min' | 'max') {
      if (ref === 'aside' && outOfRange === 'min') {
        toggleSide(false)
        return true
      }

      if (ref === 'terminal' && outOfRange === 'min') {
        toggleXterm(false)
        return true
      }

      if (ref === 'contentRightSide' && outOfRange === 'min') {
        toggleContentRightSide(false)
        return true
      }

      if (ref === 'editor') {
        if (editMode.value) return false
        if (outOfRange === 'min') {
          toggleEditor(false)
        } else if (outOfRange === 'max') {
          toggleView(false)
        }

        return false
      }

      return false
    }

    function getContainerSibling (ref: HTMLElement, type: string): HTMLElement | null {
      if (editMode.value && ref === editor.value) return preview.value
      if (editMode.value && ref === contentRightSide.value) return editor.value
      return (type === 'right'
        ? ref.nextElementSibling
        : ref.previousElementSibling) as HTMLElement | null
    }

    function clearResize () {
      if (resizeOrigin) {
        const ref = refs[resizeOrigin.ref].value
        ref.style.filter = ''
        ref.style.pointerEvents = ''

        const sibling = resizeOrigin.sibling
        if (sibling) {
          sibling.style.pointerEvents = ''
        }

        resizeOrigin = null
      }
    }

    function resizeFrame (e: MouseEvent) {
      if (e.buttons !== 1) {
        clearResize()
        return
      }

      if (!resizeOrigin) {
        return
      }

      const ref = refs[resizeOrigin.ref].value

      function checkOutOfRange (value: number) {
        if (value < resizeOrigin.min || value > resizeOrigin.max) {
          ref.style.filter = 'opacity(0.5)'
          resizeOrigin.outOfRange = value < resizeOrigin.min ? 'min' : 'max'
        } else {
          ref.style.filter = ''
          resizeOrigin.outOfRange = null
        }
      }

      // prevent pointer events when mouse in container range
      const sibling = resizeOrigin.sibling
      if (sibling) {
        ref.style.pointerEvents = 'none'
        sibling.style.pointerEvents = 'none'
      }

      if (resizeOrigin.type === 'right') {
        const offsetX = e.clientX - resizeOrigin.mouseX
        const width = (resizeOrigin.targetWidth + offsetX)

        checkOutOfRange(width)

        const fixedWidth = Math.min(resizeOrigin.max, Math.max(resizeOrigin.min, width)) + 'px'
        ref.style.width = fixedWidth
        ref.style.minWidth = fixedWidth
        ref.style.maxWidth = fixedWidth
      } else if (resizeOrigin.type === 'left') {
        const offsetX = -(e.clientX - resizeOrigin.mouseX)
        const width = (resizeOrigin.targetWidth + offsetX)

        checkOutOfRange(width)

        const fixedWidth = Math.min(resizeOrigin.max, Math.max(resizeOrigin.min, width)) + 'px'
        ref.style.width = fixedWidth
        ref.style.minWidth = fixedWidth
        ref.style.maxWidth = fixedWidth
      } else if (resizeOrigin.type === 'top') {
        const offsetY = -(e.clientY - resizeOrigin.mouseY)
        const height = (resizeOrigin.targetHeight + offsetY)

        checkOutOfRange(height)

        ref.style.height = Math.min(resizeOrigin.max, Math.max(resizeOrigin.min, height)) + 'px'
      }
      emitResize()
    }

    function resizeDone () {
      if (!resizeOrigin) {
        return
      }

      const ref = refs[resizeOrigin.ref].value

      if (resizeOrigin.outOfRange) {
        if (resizeOutOfRange(resizeOrigin.ref, resizeOrigin.outOfRange)) {
          if (resizeOrigin.type === 'right' || resizeOrigin.type === 'left') {
            ref.style.width = resizeOrigin.targetWidth + 'px'
            ref.style.maxWidth = ref.style.width
            ref.style.minWidth = ref.style.width
          }

          if (resizeOrigin.type === 'top') {
            ref.style.height = resizeOrigin.targetHeight + 'px'
          }
        }
      }

      clearResize()
    }

    function resetSize (type: any, ref: any) {
      const refEl = refs[ref].value

      if (type === 'right' || type === 'left') {
        refEl.style.width = ''
        refEl.style.minWidth = ''
        refEl.style.maxWidth = ''
      } else if (type === 'top') {
        refEl.style.height = ''
      }

      emitResize()
    }

    function initResize (type: any, ref: any, min: any, max: any, e: any) {
      const refEl = refs[ref].value
      if (!resizeOrigin && type) {
        const fixedMax = Math.max(min, max)
        resizeOrigin = {
          min,
          max: fixedMax,
          type,
          ref,
          sibling: getContainerSibling(refEl, type),
          mouseX: e.clientX,
          mouseY: e.clientY,
          targetWidth: refEl.clientWidth,
          targetHeight: refEl.clientHeight,
          targetLeft: refEl.clientLeft,
          targetTop: refEl.clientTop,
          outOfRange: null, // min max
        }
      }
    }

    function initEditorResize (e: MouseEvent) {
      if (content.value && contentRightSide.value) {
        const contentRightSideWidth = showContentRightSide.value ? contentRightSide.value.clientWidth : 0
        const availableWidth = Math.max(0, content.value.clientWidth - contentRightSideWidth)
        const minWidth = editMode.value ? Math.min(200, availableWidth / 2) : 200
        initResize(editMode.value ? 'left' : 'right', 'editor', minWidth, availableWidth - minWidth, e)
      }
    }

    function initContentRightSideResize (e: MouseEvent) {
      if (content.value && editor.value) {
        const editorWidth = showEditor.value && showView.value ? editor.value.clientWidth : 0
        const width = content.value.clientWidth
        const paneMinWidth = Math.min(180, width / 3)
        const sideMinWidth = editMode.value ? Math.min(200, width / 3) : 200
        const reservedEditorWidth = editor.value.style.width ? editorWidth : paneMinWidth
        const maxWidth = editMode.value ? width - paneMinWidth - reservedEditorWidth : width - 200 - editorWidth
        initResize('left', 'contentRightSide', editMode.value ? Math.min(sideMinWidth, Math.max(0, maxWidth)) : sideMinWidth, maxWidth, e)
      }
    }

    watchPostEffect(() => {
      // clean width for editor when only one view
      if (showEditor.value !== showView.value) {
        if (editor.value) {
          editor.value.style.width = ''
          editor.value.style.minWidth = ''
          editor.value.style.maxWidth = ''
        }
      }
    })

    let contentResizeObserver: ResizeObserver | null = null

    function fitEditPanes () {
      if (!editMode.value || !content.value || !editor.value || !contentRightSide.value) return
      const width = content.value.clientWidth
      if (!width) return
      const side = contentRightSide.value
      const paneMinWidth = Math.min(180, width / 3)
      if (showContentRightSide.value && side.style.width && side.clientWidth > width - 2 * paneMinWidth) {
        resetSize('left', 'contentRightSide')
      }
      const availableWidth = width - (showContentRightSide.value ? side.clientWidth : 0)
      if (editor.value.style.width && editor.value.clientWidth > availableWidth - Math.min(180, availableWidth / 2)) {
        resetSize('left', 'editor')
      }
    }

    function updateContentTop () {
      if (content.value) {
        document.documentElement.style.setProperty('--g-workbench-content-top', `${content.value.getBoundingClientRect().top}px`)
        fitEditPanes()
      }
    }

    onMounted(() => {
      if (isEmbeddedWorkspace) editWindow.__newApp3SetEditMode = setEditMode
      containerRefs.forEach(([name, element]) => setContainerDom(name, element.value))

      updateContentTop()
      contentResizeObserver = new ResizeObserver(updateContentTop)
      contentResizeObserver.observe(content.value!)

      window.addEventListener('resize', emitResize)
      window.document.addEventListener('mousemove', resizeFrame)
      window.document.addEventListener('mouseup', resizeDone)
    })

    onBeforeUnmount(() => {
      if (editWindow.__newApp3SetEditMode === setEditMode) delete editWindow.__newApp3SetEditMode
      contentResizeObserver?.disconnect()
      document.documentElement.style.removeProperty('--g-workbench-content-top')
      containerRefs.forEach(([name]) => setContainerDom(name, null))

      window.removeEventListener('resize', emitResize)
      window.document.removeEventListener('mousemove', resizeFrame)
      window.document.removeEventListener('mouseup', resizeDone)
    })

    const showFooter = $args().get('show-status-bar') !== 'false'

    return {
      resetSize,
      initResize,
      initEditorResize,
      initContentRightSideResize,
      showSide,
      showXterm: FLAG_DISABLE_XTERM ? false : showXterm,
      showFooter,
      showView,
      showEditor,
      showContentRightSide,
      presentation,
      isElectron,
      editMode,
      activeFile,
      layout,
      aside,
      right,
      editor,
      preview,
      terminal,
      content,
      contentRightSide,
    }
  },
})
</script>

<style lang="scss" scoped>
.layout {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;

  &.presentation {
    .terminal,
    .left,
    .right-before,
    .editor,
    .header,
    .footer {
      display: none;
    }

    .preview {
      width: 100%;
      display: block !important;
    }
  }
}

.header {
  height: 30px;
}

.main {
  display: flex;
  height: 0;
  width: 100%;
  flex: 1;
}

.left {
  position: relative;
  width: 17vw;
  flex: none;
  height: 100%;
  border-right: 1px solid var(--g-color-86);
  display: flex;
  flex-direction: column;
  background: var(--g-color-98);

  ::v-deep(.action-bar .btns) {
    opacity: 0;
    transition: 0.2s;
  }

  &:hover ::v-deep(.action-bar .btns) {
    opacity: 1;
  }
}

.sash-left {
  z-index: 11;
  height: 100%;
  position: absolute;
  left: 0;
  top: 0;
  width: 4px;
  cursor: ew-resize;
  pointer-events: auto;
}

.sash-right {
  z-index: 11;
  height: 100%;
  position: absolute;
  right: -2px;
  top: 0;
  width: 4px;
  cursor: ew-resize;
  pointer-events: auto;
}

.sash-top {
  z-index: 11;
  width: 100%;
  position: absolute;
  left: 0;
  top: 0;
  height: 4px;
  cursor: ns-resize;
  pointer-events: auto;
}

.right {
  flex: 1;
  width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.right-before {
  flex: none;
}

.content {
  flex: 1;
  height: 0;
  display: flex;
  overflow: hidden;
}

.editor {
  height: 100%;
  position: relative;
  flex: 1 1 50%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--g-color-86);
}

.newapp3-source-body, .newapp3-preview-frame, .newapp3-live-preview, .newapp3-preview-body {
  width: 100%;
  height: 100%;
  min-height: 0;
}

.newapp3-edit-mode {
  .preview {
    order: -1;
    border-right: 1px solid var(--g-color-83);
  }

  .editor {
    border-right: none;
  }

  .content-right-side {
    width: clamp(160px, 34%, 300px);
  }

  .newapp3-source-heading, .newapp3-preview-heading {
    display: flex;
    align-items: center;
    box-sizing: border-box;
    gap: 8px;
    height: 34px;
    flex: none;
    padding: 0 11px;
    border: 0;
    border-bottom: 1px solid var(--g-color-88);
    color: inherit;
    background: var(--g-color-97);
    font-size: 12px;
  }

  .newapp3-source-body {
    height: auto;
    flex: 1 1 auto;
  }

  .newapp3-source-title {
    flex: none;
    font-weight: 600;
    color: var(--g-color-33);
  }

  .newapp3-source-name, .newapp3-preview-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .newapp3-preview-frame {
    display: flex;
    box-sizing: border-box;
    flex-direction: column;
    padding: 10px;
    overflow: hidden;
    background: var(--g-color-98);
  }

  .newapp3-preview-card {
    display: flex;
    box-sizing: border-box;
    flex-direction: column;
    flex: 1 1 auto;
    overflow: hidden;
    border: 1px solid var(--g-color-86);
    border-radius: 7px;
    background: var(--g-background-color);
  }

  .newapp3-preview-heading { background: var(--g-color-active-x); }
  .newapp3-preview-name { font-weight: 600; }
  .newapp3-preview-note { flex: none; margin-inline-start: auto; color: var(--g-color-accent); font-size: 11px; }

  .newapp3-preview-body {
    height: auto;
    flex: 1 1 auto;
    overflow: hidden;
  }

  :deep(.markdown-view) {
    padding: 14px;
  }
}

.terminal {
  height: 200px;
  flex: none;
  position: relative;
}

.preview {
  height: 100%;
  flex: 1 1 50%;
  min-width: 0;
  box-sizing: border-box;
  position: relative;

  &.preview-hidden {
    visibility: hidden;
    width: 0;
    flex: none;
  }
}

.content-right-side {
  height: 100%;
  width: 300px;
  flex: none;
  position: relative;
  border-left: 1px solid var(--g-color-86);
  background: var(--g-color-98);
}

.footer {
  width: 100vw;
  height: 20px;
  flex: none;
}

@media print {
  .terminal,
  .left,
  .editor,
  .header,
  .footer {
    display: none;
  }

  .preview {
    width: 100%;
    height: fit-content;
  }

  .layout {
    height: auto;
  }

  .right {
    display: block;
  }

  .content {
    height: initial;
  }
}
</style>
