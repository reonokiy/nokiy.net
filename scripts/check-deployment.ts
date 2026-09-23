import { contentDatabaseId } from '../config/deployment'

// D1 IDs are public resource identifiers. Credentials stay in Wrangler's auth store.
const id = contentDatabaseId
if (!id || id === '00000000-0000-0000-0000-000000000000' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) {
  throw new Error('A production deployment requires a real D1 database ID. Unset NUXT_CONTENT_LOCAL_PREVIEW and check config/deployment.ts or NUXT_CONTENT_D1_ID.')
}
