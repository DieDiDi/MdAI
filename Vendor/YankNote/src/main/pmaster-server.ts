import { app, dialog } from 'electron'
import * as fs from 'fs-extra'
import * as path from 'path'
import * as yargs from 'yargs'
import startup from './startup'
import server, { killPtyProcesses } from './server'
import { registerAction } from './action'
import { getProxyDispatcher, newProxyDispatcher } from './proxy-dispatcher'
import config from './config'
import './proxy'
import { initEnvs } from './envs'
import './i18n'
import { USER_DIR } from './constant'
import { createCodexBridge } from './server/newapp3-codex'

const codexToken = process.env.NEWAPP3_CODEX_TOKEN
delete process.env.NEWAPP3_CODEX_TOKEN
const codex = codexToken ? createCodexBridge(codexToken, undefined, path.join(USER_DIR, 'panel')) : undefined
const profileDirectory = path.join(USER_DIR, 'runtime')
fs.ensureDirSync(profileDirectory)
app.setName('MdAI Notes Service')
app.setPath('userData', profileDirectory)
registerAction('get-proxy-dispatcher', getProxyDispatcher)
registerAction('new-proxy-dispatcher', newProxyDispatcher)
registerAction('show-open-dialog', (options: any) => dialog.showOpenDialog(options))
registerAction('get-main-widow', () => undefined)
// MdAI owns the window, menus and application shortcuts.
for (const name of ['refresh-menus', 'shortcuts.reload', 'updater.change-source',
  'show-main-window', 'hide-main-window']) registerAction(name, () => {})

app.whenReady().then(() => {
  app.dock?.hide()
  startup()
  initEnvs()
  // Files explicitly opened from MdAI use the normal editor/save workflow.
  config.set('editor.external-file-readonly', false)
  config.get('extension.auto-upgrade', false)
  const result = server(0, { embedded: true, codex })
  if (!result.server) throw new Error('Yank Note backend did not start')
  result.server.once('listening', () => {
    const port = result.server.address().port
    fs.writeJsonSync(String(yargs.argv['ready-file']), { url: `http://127.0.0.1:${port}/` })
  })
  result.server.on('error', (error: Error) => { console.error(error); app.exit(1) })
}).catch((error) => { console.error(error); app.exit(1) })

process.stdin.resume()
process.stdin.on('end', () => app.quit())
process.once('SIGTERM', () => app.quit())
let quitting = false
let quitReady = false
app.on('before-quit', (event) => {
  if (quitReady) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  void Promise.allSettled([killPtyProcesses(), codex?.shutdown()]).then(() => {
    quitReady = true
    app.quit()
  })
})
