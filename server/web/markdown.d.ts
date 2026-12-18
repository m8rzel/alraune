// Typen für markdown.js (die Web-Ansicht bleibt reines JavaScript; Tests und tsc brauchen die Signaturen)
export interface MdNode {
  t: string
  [k: string]: unknown
}
export function parseInline(src: string): MdNode[]
export function parseMarkdown(text: string): MdNode[]
export function toDom(doc: Document, nodes: MdNode[]): DocumentFragment
