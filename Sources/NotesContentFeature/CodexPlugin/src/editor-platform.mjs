import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants, readFileSync } from 'node:fs'

export { randomUUID }

export function checkDiskSynchronously(doc, fail) {
  let hash
  try {
    accessSync(doc.absolutePath, constants.W_OK)
    hash = createHash('md5').update(readFileSync(doc.absolutePath)).digest('hex')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') fail('deleted', '目标笔记已删除或移动。')
    if (error.code === 'EACCES' || error.code === 'EPERM') fail('read_only', '目标笔记无法写入。')
    throw error
  }
  if (hash !== doc.contentHash) fail('conflict', '磁盘内容已变化。请在 Yank Note 重新载入笔记后发起请求。')
}
