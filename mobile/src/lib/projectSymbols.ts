// Symbols a project can have instead of its image or initials, same names as on the desktop
// (src/renderer/src/components/project-symbols.ts; tests/mobile-sidebar.test.ts compares both lists).
import { BookOpen, Bot, Briefcase, Code2, Database, FlaskConical, Folder, Globe, Heart, Layers, Leaf, Music, PenTool, Rocket, Sparkles, Star, Terminal, Wrench, type LucideIcon } from 'lucide-react-native'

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
