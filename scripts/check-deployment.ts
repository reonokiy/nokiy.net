// D1 IDs are public resource identifiers. Credentials stay in Wrangler's auth store.
const id = process.env.NUXT_CONTENT_D1_ID
if (!id || id === '00000000-0000-0000-0000-000000000000' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) {
  throw new Error('Set NUXT_CONTENT_D1_ID to the production nokiy-net-content D1 database ID before deploying. The local preview database must never be deployed.')
}
