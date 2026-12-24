import { describe, expect, it, vi } from 'vitest'
import type { ContextMenuParams } from 'electron'

vi.mock('electron', () => ({ app: {}, clipboard: {}, dialog: {}, Menu: {}, shell: {} }))
const { contextMenuItems, imageFromDataUrl } = await import('../src/main/context-menu')

const flags = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canDelete: false, canSelectAll: true, canEditRichly: false }
const none = { linkURL: '', linkText: '', selectionText: '', mediaType: 'none' as const, srcURL: '', altText: '', hasImageContents: false, isEditable: false, editFlags: flags, x: 3, y: 4 }

function menu(p: Partial<ContextMenuParams>) {
  const act = { open: vi.fn(), copyText: vi.fn(), copyImageAt: vi.fn(), saveImage: vi.fn() }
  const items = contextMenuItems({ ...none, ...p }, act)
  const click = (label: string) => (items.find((i) => i.label === label)!.click as () => void)()
  return { act, items, click, labels: items.map((i) => (i.type === 'separator' ? '-' : i.label)) }
}

describe('right-click menu', () => {
  it('shows nothing where there is nothing to do', () => {
    expect(menu({}).labels).toEqual([])
    expect(menu({ selectionText: ' \n' }).labels).toEqual([])
  })

  it('opens and copies web links', () => {
    const m = menu({ linkURL: 'https://example.com/a', linkText: 'Beispiel' })
    expect(m.labels).toEqual(['Link öffnen', 'Link kopieren', 'Linktext kopieren'])
    m.click('Link öffnen')
    expect(m.act.open).toHaveBeenCalledWith('https://example.com/a')
    m.click('Link kopieren')
    expect(m.act.copyText).toHaveBeenLastCalledWith('https://example.com/a')
    m.click('Linktext kopieren')
    expect(m.act.copyText).toHaveBeenLastCalledWith('Beispiel')
  })

  it('never offers app-internal or unsafe addresses', () => {
    for (const linkURL of ['file:///app/index.html#', 'http-evil:x', 'javascript:alert(1)']) expect(menu({ linkURL, linkText: 'Titel' }).labels).toEqual(['Linktext kopieren'])
  })

  it('copies the bare email address', () => {
    const m = menu({ linkURL: 'mailto:a%2Bb@example.com?subject=x', linkText: 'Mail' })
    m.click('E-Mail-Adresse kopieren')
    expect(m.act.copyText).toHaveBeenCalledWith('a+b@example.com')
    expect(m.act.open).not.toHaveBeenCalled()
  })

  it('copies selected text, also on a link', () => {
    const editFlags = { ...flags, canCopy: true }
    expect(menu({ selectionText: 'Text', editFlags }).items).toMatchObject([{ label: 'Kopieren', role: 'copy', enabled: true }])
    expect(menu({ selectionText: 'Text', editFlags, linkURL: 'https://example.com/', linkText: 'x' }).labels).toEqual(['Link öffnen', 'Link kopieren', '-', 'Kopieren'])
  })

  it('offers editing in input fields', () => {
    const m = menu({ isEditable: true, editFlags: { ...flags, canPaste: true } })
    expect(m.labels).toEqual(['Ausschneiden', 'Kopieren', 'Einfügen', '-', 'Alles auswählen'])
    expect(m.items.map((i) => i.enabled)).toEqual([false, false, true, undefined, true])
  })

  it('copies images', () => {
    const m = menu({ mediaType: 'image', hasImageContents: true })
    m.click('Bild kopieren')
    expect(m.act.copyImageAt).toHaveBeenCalledWith(3, 4)
    expect(m.labels).toEqual(['Bild kopieren'])
  })

  it('saves images the window already has', () => {
    const srcURL = `data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`
    const m = menu({ mediaType: 'image', hasImageContents: true, srcURL, altText: 'Foto/1.png' })
    m.click('Bild sichern unter …')
    expect(m.act.saveImage).toHaveBeenCalledWith(srcURL, 'Foto/1.png')
    expect(imageFromDataUrl(srcURL, 'Foto/1.png')).toEqual({ name: 'Foto 1.jpg', bytes: Buffer.from('jpg') })
    expect(imageFromDataUrl('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E', '')).toEqual({ name: 'Bild.svg', bytes: Buffer.from('<svg/>') })
    expect(imageFromDataUrl('data:text/html,x', 'a')).toBeNull()
  })
})
