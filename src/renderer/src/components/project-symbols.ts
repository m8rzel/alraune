// Selection of project icons (lucide). The choice is stored locally per project (prefs "projectSymbols").
// Without a choice a project shows its own image (lib/projectIcons.ts), without an image its initials.
import { Bot, BookOpen, Briefcase, Code2, Database, FlaskConical, Folder, Globe, Heart, Layers, Leaf, Music, PenTool, Rocket, Sparkles, Star, Terminal, Wrench, type LucideIcon } from 'lucide-react'

/** Explicitly initials, although the project has its own image. */
export const INITIALS = 'initials'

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
