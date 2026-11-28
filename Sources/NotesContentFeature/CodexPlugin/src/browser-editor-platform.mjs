export function randomUUID() {
  return window.crypto.randomUUID()
}

export function checkDiskSynchronously() {
  throw new Error('内嵌编辑器需要使用异步文件核对。')
}
