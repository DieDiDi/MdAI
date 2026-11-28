// SPDX-License-Identifier: AGPL-3.0-or-later
import { requestSidePanel } from './browser-runtime.mjs'
import { isAppearanceImage } from './vendor/settings/appearance.ts'

function pickImage() {
  return new Promise(resolve => {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'image/png,image/jpeg,image/webp,image/gif'
    picker.hidden = true
    document.body.append(picker)
    const done = file => {
      picker.remove()
      resolve(file)
    }
    picker.addEventListener('cancel', () => done(null), { once: true })
    picker.addEventListener('change', () => done(picker.files[0] ?? null), { once: true })
    picker.click()
  })
}

async function resizeImage(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('请选择 20 MB 以内的图片。')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('无法调整图片尺寸。')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    for (const quality of [.85, .7, .5]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      if (isAppearanceImage(dataUrl)) return dataUrl
    }
    throw new Error('缩小后的图片仍超过存储限制。')
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const appearanceImages = {
  async chooseImage() {
    const file = await pickImage()
    if (!file) return null
    const dataUrl = await resizeImage(file)
    await requestSidePanel('setPanelBackgroundImage', { dataUrl })
    return { name: file.name.slice(0, 120), dataUrl }
  },
  loadImage: () => requestSidePanel('getPanelBackgroundImage'),
  removeImage: () => requestSidePanel('setPanelBackgroundImage', { dataUrl: null }),
}
