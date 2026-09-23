// D1 resource identifiers are public configuration, not credentials.
// CI tests can explicitly select the local-only database; normal builds use production.
export const contentDatabaseId = process.env.NUXT_CONTENT_LOCAL_PREVIEW === '1'
  ? '00000000-0000-0000-0000-000000000000'
  : process.env.NUXT_CONTENT_D1_ID || '924eb4cf-e1b9-4296-a4ff-b661230b4fbd'
