// Types for markdown.js (the web view stays plain JavaScript; tests and tsc need the signatures)
export interface MdNode {
  t: string
  [k: string]: unknown
}
export function parseInline(src: string): MdNode[]
export function parseMarkdown(text: string): MdNode[]
export function toDom(doc: Document, nodes: MdNode[]): DocumentFragment
