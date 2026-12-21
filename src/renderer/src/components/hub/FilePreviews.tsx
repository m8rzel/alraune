// Vorschau hochgeladener Dateien, die das abgeschottete iframe nicht zeigen kann:
// CSV als Tabelle (selbst eingelesen) und PDF in Chromiums eingebautem Betrachter.
import { useMemo } from 'react'
import { localeTag, t, tn } from '@shared/i18n'
import { parseCsv } from '../../lib/csv'

export const MAX_CSV_ROWS = 2000

export const isCsvPath = (p: string | undefined | null): boolean => !!p && /\.(csv|tsv)$/i.test(p)
export const isPdfPath = (p: string | undefined | null): boolean => !!p && /\.pdf$/i.test(p)

/** Adresse einer Version im Artefakt-Schema (ohne Version: aktueller Stand). */
export const artifactFileUrl = (artifactId: string, version?: number): string => `leitstand-artifact://${artifactId}/${version ? `@v${version}/` : ''}`

/**
 * PDF ohne sandbox: Chromiums PDF-Betrachter startet in einem abgeschotteten iframe nicht.
 * Unbedenklich, weil nur Dateien mit .pdf-Endung aus dem eigenen Schema hier landen – das Protokoll liefert sie
 * als application/pdf mit nosniff und CSP default-src 'none' aus, eigene Skripte des Artefakts laufen also nicht,
 * und die fremde Herkunft (leitstand-artifact://<id>) hat keinen Zugriff auf die App.
 */
export function PdfFrame({ artifactId, atVersion, version, title }: { artifactId: string; atVersion?: number; version: number; title: string }) {
  // Version im Query-Teil, damit das iframe nach einer neuen Version wirklich neu lädt
  const src = `${artifactFileUrl(artifactId, atVersion)}?v=${version}`
  return <iframe key={src} title={title} src={src} className="h-full w-full flex-1 border-0 bg-white" />
}

export function CsvTable({ text, fileTruncated }: { text: string; fileTruncated?: boolean }) {
  const parsed = useMemo(() => parseCsv(text, MAX_CSV_ROWS + 1), [text])
  const [head, ...body] = parsed.rows
  const width = parsed.rows.reduce((m, r) => Math.max(m, r.length), 0)
  const more = parsed.truncated || fileTruncated
  if (!head) return <div className="m-auto text-[13px] text-muted">{t('The file is empty.')}</div>
  const cells = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? '')
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-separate border-spacing-0 text-[12.5px] leading-[1.45]">
          <thead>
            <tr>
              <th className="sticky top-0 left-0 z-20 border-r border-b border-line bg-raised2 px-2 py-1.5 text-right font-normal text-faint tabular-nums" />
              {cells(head).map((c, i) => (
                <th key={i} className="sticky top-0 z-10 max-w-[28rem] border-b border-line bg-raised2 px-3 py-1.5 text-left font-medium whitespace-nowrap text-ink">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((r, n) => (
              <tr key={n} className="hover:bg-hover">
                <td className="sticky left-0 border-r border-b border-line-soft bg-surface px-2 py-1 text-right text-faint tabular-nums">{n + 1}</td>
                {cells(r).map((c, i) => (
                  <td key={i} title={c.length > 60 ? c : undefined} className="max-w-[28rem] truncate border-b border-line-soft px-3 py-1 whitespace-nowrap text-text2">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex-none border-t border-line-soft px-3 py-1.5 text-[12px] text-muted">
        {more
          ? t('Showing the first {count} rows. Use “Download” for the whole file.', { count: body.length.toLocaleString(localeTag()) })
          : `${tn(body.length, '{count} row', '{count} rows', { count: body.length.toLocaleString(localeTag()) })} · ${tn(width, '{count} column', '{count} columns')}`}
      </div>
    </div>
  )
}
