// Migrations of the feature areas. Run after the numbered base migrations (schema.ts),
// recorded in the applied_migrations table so that areas can grow independently of each other.
import { migrations as accounts } from './accounts'
import { migrations as browser } from './browser'
import { migrations as hub } from './hub'
import { migrations as locations } from './locations'
import { migrations as phase2 } from './phase2'
import { migrations as projects } from './projects'
import { migrations as runa } from './runa'
import { migrations as simulator } from './simulator'
import { migrations as sync } from './sync'
import type { FeatureMigration } from './types'

export const FEATURE_MIGRATIONS: FeatureMigration[] = [...phase2, ...browser, ...locations, ...hub, ...projects, ...sync, ...simulator, ...runa, ...accounts]
