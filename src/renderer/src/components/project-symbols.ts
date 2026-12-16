// Auswahl an Projektsymbolen (lucide). Die Wahl wird lokal je Projekt gespeichert (prefs „projectSymbols“).
import { Bot, BookOpen, Briefcase, Code2, Database, FlaskConical, Folder, Globe, Heart, Layers, Leaf, Music, PenTool, Rocket, Sparkles, Star, Terminal, Wrench, type LucideIcon } from 'lucide-react'

export const PROJECT_SYMBOLS: Record<string, LucideIcon> = {
  folder: Folder,
  code: Code2,
  terminal: Terminal,
  rocket: Rocket,
  book: BookOpen,
  briefcase: Briefcase,
  globe: Globe,
  database: Database,
  bot: Bot,
  wrench: Wrench,
  sparkles: Sparkles,
  flask: FlaskConical,
  layers: Layers,
  pen: PenTool,
  leaf: Leaf,
  heart: Heart,
  star: Star,
  music: Music
}
