import { contentDatabaseId, outlineDatabaseId, validateDeploymentDatabases } from '../config/deployment'

// D1 IDs are public resource identifiers. Credentials stay in Wrangler's auth store.
try {
  validateDeploymentDatabases(contentDatabaseId, outlineDatabaseId)
  console.log('Production D1 bindings are valid: DB and OUTLINE_DB use separate databases.')
}
catch (error) {
  console.error(error instanceof Error ? error.message : 'Invalid production D1 configuration.')
  process.exitCode = 1
}
