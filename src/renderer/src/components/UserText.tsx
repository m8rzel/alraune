// Text of your own message: raw, only replies to selected passages show their quote set apart instead of with ">",
// and web addresses are tags.
import { LinkedText } from './LinkTag'
import { splitQuotes } from '../lib/quote'

export function UserText({ text, mentions }: { text: string; mentions?: boolean }) {
  const parts = splitQuotes(text)
  if (!parts) return <LinkedText text={text} mentions={mentions} />
  return (
    <div className="flex flex-col gap-1.5">
      {parts.map((p, i) =>
        p.kind === 'quote' ? (
          <blockquote key={i} title={p.text} className="m-0 line-clamp-3 border-l-2 border-line3 pl-2.5 read-[13.5px] leading-[1.5] text-muted not-first:mt-1.5">
            {p.text}
          </blockquote>
        ) : p.kind === 'rule' ? (
          <hr key={i} className="my-1 w-full border-0 border-t border-line3" />
        ) : (
          <div key={i}><LinkedText text={p.text} mentions={mentions} /></div>
        )
      )}
    </div>
  )
}
