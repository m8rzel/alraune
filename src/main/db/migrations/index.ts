// Migrationen der Funktionsbereiche. Laufen nach den nummerierten Grund-Migrationen (schema.ts),
// gemerkt in der Tabelle applied_migrations, damit Bereiche unabhängig voneinander wachsen können.
import { migrations as browser } from './browser'
import { migrations as hub } from './hub'
import { migrations as locations } from './locations'
import { migrations as phase2 } from './phase2'
import { migrations as projects } from './projects'
import { migrations as simulator } from './simulator'
import { migrations as sync } from './sync'
import type { FeatureMigration } from './types'

export const FEATURE_MIGRATIONS: FeatureMigration[] = [...phase2, ...browser, ...locations, ...hub, ...projects, ...sync, ...simulator]
