// Text einer eigenen Nachricht: roh, nur ein Zitat am Anfang (Antworten) steht abgesetzt statt mit „>“.
import { splitQuote } from '../lib/quote'

export function UserText({ text }: { text: string }) {
  const parts = splitQuote(text)
  if (!parts) return <>{text}</>
  return (
    <>
      <blockquote title={parts.quote} className="m-0 mb-1.5 line-clamp-3 border-l-2 border-line3 pl-2.5 text-[13.5px] leading-[1.5] text-muted">
        {parts.quote}
      </blockquote>
      {parts.rest}
    </>
  )
}
