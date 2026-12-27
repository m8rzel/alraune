// Runa in 3D. Until the figure is loaded, and on devices without WebGL, a picture of the same mood stands there.
import { useEffect, useRef, useState } from 'react'
import type { RunaRole } from '@shared/api/runa'
import { t } from '@shared/i18n'
import { cx } from '../../lib/format'
import type { Figure, FigureAccessory, FigureLeaf, FigureMood } from './figure'
import avatar from './img/avatar.webp'
import barett from './img/barett.webp'
import beat from './img/beat.webp'
import brille from './img/brille.webp'
import challenge from './img/challenge.webp'
import happy from './img/happy.webp'
import headset from './img/headset.webp'
import idle from './img/idle.webp'
import krawatte from './img/krawatte.webp'
import need from './img/need.webp'
import sleep from './img/sleep.webp'
import think from './img/think.webp'
import work from './img/work.webp'

const STILL: Record<FigureMood, string> = { idle, beat, sleep, work, think, challenge, need, happy }
const ACCESSORY: Record<RunaRole, FigureAccessory> = { review: 'brille', product: 'krawatte', design: 'barett', customer: 'headset' }

/** Her in each role, for the role cards. */
export const ROLE_PICTURE: Record<RunaRole, string> = { review: brille, product: krawatte, design: barett, customer: headset }

/** Small picture of one mood, e.g. in the diary. */
export const moodPicture = (mood: FigureMood): string => STILL[mood]

export function RunaAvatar({ size = 20, className }: { size?: number; className?: string }) {
  return <img src={avatar} alt="" draggable={false} width={size} height={size} className={cx('flex-none object-contain', className)} />
}

/** The whole figure in a lilac circle. */
export function RunaBadge({ size, mood, className }: { size: number; mood?: FigureMood; className?: string }) {
  return (
    <span className={cx('flex flex-none items-center justify-center overflow-hidden rounded-full bg-runa', className)} style={{ width: size, height: size }}>
      <img src={mood ? STILL[mood] : avatar} alt="" draggable={false} className="h-[92%] w-[92%] object-contain" />
    </span>
  )
}

/** cy: height the camera looks at (smaller = figure higher in the picture), zoom: size in the picture. Both only at the start. */
export function RunaFigure({ mood, leaves, role, selected = -1, cy = 0.38, zoom = 1, className }: { mood: FigureMood; leaves: FigureLeaf[]; role?: RunaRole | null; selected?: number; cy?: number; zoom?: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const figure = useRef<Figure | null>(null)
  const [live, setLive] = useState(false)
  const acc = role ? ACCESSORY[role] : null
  const leafKey = leaves.join()
  const now = useRef({ mood, acc, leaves })
  now.current = { mood, acc, leaves }

  useEffect(() => {
    let gone = false
    void import('./figure')
      .then(({ create }) => {
        if (gone || !canvas.current) return
        figure.current = create(canvas.current, { ...now.current, cy, zoom }).start()
        setLive(true)
      })
      // No WebGL: the picture stays
      .catch((err) => console.warn('[runa] figure not available:', err))
    return () => {
      gone = true
      figure.current?.stop?.()
      figure.current = null
    }
  }, [])
  useEffect(() => figure.current?.setMood(mood), [mood, live])
  useEffect(() => figure.current?.setAcc(acc), [acc, live])
  useEffect(() => figure.current?.highlight(selected), [selected, leafKey, live])
  useEffect(() => figure.current?.setLeaves(leafKey.split(',').filter(Boolean) as FigureLeaf[]), [leafKey, live])

  return (
    <div className={cx('relative', className)} role="img" aria-label={t('Runa, a plush mandrake')} data-testid="runa-figure" data-mood={mood} data-live={live || undefined}>
      <canvas ref={canvas} className={cx('absolute inset-0 h-full w-full transition-opacity duration-300', !live && 'opacity-0')} />
      {!live && <img src={STILL[mood]} alt="" draggable={false} className="absolute inset-0 h-full w-full object-contain" />}
    </div>
  )
}
