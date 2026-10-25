// D1 resource identifiers are public configuration, not credentials.
// CI tests can explicitly select the local-only database; normal builds use production.
export const contentDatabaseId = process.env.NUXT_CONTENT_LOCAL_PREVIEW === '1'
  ? '00000000-0000-0000-0000-000000000000'
  : process.env.NUXT_CONTENT_D1_ID || '924eb4cf-e1b9-4296-a4ff-b661230b4fbd'

export const outlineDatabaseId = process.env.NUXT_CONTENT_LOCAL_PREVIEW === '1'
  ? '00000000-0000-0000-0000-000000000001'
  : process.env.NUXT_OUTLINE_D1_ID || '23d78236-fd70-4427-87f9-47787aa8e0ef'

export const outlineBaseUrl = process.env.NUXT_OUTLINE_BASE_URL || 'https://docs.nokiy.net'
export const outlineCollection = process.env.NUXT_OUTLINE_COLLECTION || 'blog-8L8kxris6V'

export function validateDeploymentDatabases(contentId: string, outlineId: string) {
  const validId = (id: string) => /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
    && !/^00000000-0000-0000-0000-00000000000[01]$/.test(id)
  if (!validId(contentId))
    throw new Error('Production requires a real content D1 ID. Unset NUXT_CONTENT_LOCAL_PREVIEW and check NUXT_CONTENT_D1_ID or config/deployment.ts.')
  if (!validId(outlineId))
    throw new Error('Production requires a separate Outline D1 database. Create nokiy-net-outline and set NUXT_OUTLINE_D1_ID in .env or the build environment.')
  if (contentId.toLowerCase() === outlineId.toLowerCase())
    throw new Error('OUTLINE_DB must use a separate D1 database from the Nuxt Content DB.')
}
