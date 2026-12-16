export interface FeatureMigration {
  /** Eindeutiger, dauerhafter Name, z. B. 'hub-1-artifact-versions'. */
  name: string
  sql: string
}
