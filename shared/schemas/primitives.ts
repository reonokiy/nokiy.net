import { z } from 'zod'
import { isValidAtUri, isValidCid, isValidDid, isValidRkey } from '../contracts/atproto'

export const CURRENT_PDS_SCHEMA_VERSION = 2 as const

export const cidSchema = z.string().trim().refine(isValidCid, { message: 'Invalid CID' })
export const didSchema = z.string().trim().refine(isValidDid, { message: 'Invalid DID' })
export const atUriSchema = z.string().trim().refine(isValidAtUri, { message: 'Invalid AT URI' })
export const rkeySchema = z.string().trim().refine(isValidRkey, { message: 'Invalid rkey' })

export const isoDatetimeSchema = z.string().trim().refine(
  value => value.length >= 10 && !Number.isNaN(Date.parse(value)),
  { message: 'Invalid ISO-8601 datetime' },
)

export const safeHttpUrlSchema = z.string().trim().max(2048).refine(
  (value) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    }
    catch {
      return false
    }
  },
  { message: 'URL must be a valid http(s) URL' },
)

export const blobRefSchema = z.object({
  $type: z.literal('blob'),
  ref: z.object({
    $link: cidSchema,
  }),
  mimeType: z.string().trim().min(1).max(128),
  size: z.number().int().nonnegative(),
})

export const strongRefSchema = z.object({
  uri: atUriSchema,
  cid: cidSchema,
})

export const dimensionsSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})

export const syndicationSchema = z.object({
  bsky: strongRefSchema.optional(),
})

export const placeholderDataUrlSchema = z.string().max(16_384).refine(
  value => value.startsWith('data:image/'),
  { message: 'Placeholder must be a data:image/* URI' },
)

export const tagListSchema = z.array(z.string().trim().min(1).max(64)).max(50)

export type SyndicationRecord = z.infer<typeof syndicationSchema>
export type DimensionsRecord = z.infer<typeof dimensionsSchema>

export interface VersionEntry<TSchema extends z.ZodType, TCurrent> {
  schema: TSchema
  upcast?: (value: z.infer<TSchema>) => TCurrent
}

export interface VersionedRecordCodec<TCurrent, TVersion extends number = typeof CURRENT_PDS_SCHEMA_VERSION> {
  readonly collection: string
  readonly currentVersion: TVersion
  readonly supportedVersions: readonly number[]
  readonly currentSchema: z.ZodType<TCurrent>
  readonly schema: z.ZodType<TCurrent>
  parse: (input: unknown) => TCurrent
  safeParse: (input: unknown) => z.ZodSafeParseResult<TCurrent>
  parseCurrent: (input: unknown) => TCurrent
  safeParseCurrent: (input: unknown) => z.ZodSafeParseResult<TCurrent>
}

/**
 * Create a versioned PDS record codec that validates the explicit `schemaVersion`
 * discriminator and provides a clean hook for future `vN -> v(N+1)` upcasting.
 */
export function defineVersionedRecordCodec<
  TCurrent extends { $type: string, schemaVersion: TVersion },
  TVersion extends number,
>(options: {
  collection: TCurrent['$type']
  currentVersion: TVersion
  currentSchema: z.ZodType<TCurrent>
  legacyVersions?: Record<number, VersionEntry<z.ZodType, TCurrent>>
}): VersionedRecordCodec<TCurrent, TVersion> {
  const versionMap = new Map<number, VersionEntry<z.ZodType, TCurrent>>()
  if (options.legacyVersions) {
    for (const [rawVer, entry] of Object.entries(options.legacyVersions))
      versionMap.set(Number(rawVer), entry)
  }
  versionMap.set(options.currentVersion, { schema: options.currentSchema })

  const supportedVersions = Array.from(versionMap.keys()).sort((a, b) => a - b)

  const schema: z.ZodType<TCurrent> = z.unknown().transform((input, ctx) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      ctx.addIssue({
        code: 'custom',
        message: `Expected object record for ${options.collection}`,
      })
      return z.NEVER
    }

    const rawRecord = input as Record<string, unknown>
    if (rawRecord.$type !== options.collection) {
      ctx.addIssue({
        code: 'custom',
        path: ['$type'],
        message: `Expected $type "${options.collection}", received ${JSON.stringify(rawRecord.$type)}`,
      })
      return z.NEVER
    }

    const version = rawRecord.schemaVersion
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      ctx.addIssue({
        code: 'custom',
        path: ['schemaVersion'],
        message: `Missing or invalid schemaVersion for ${options.collection} (supported: ${supportedVersions.join(', ')})`,
      })
      return z.NEVER
    }

    const entry = versionMap.get(version)
    if (!entry) {
      ctx.addIssue({
        code: 'custom',
        path: ['schemaVersion'],
        message: `Unsupported schemaVersion ${version} for ${options.collection} (supported: ${supportedVersions.join(', ')})`,
      })
      return z.NEVER
    }

    const parsed = entry.schema.safeParse(input)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: 'custom',
          path: issue.path,
          message: issue.message,
        })
      }
      return z.NEVER
    }

    return entry.upcast ? entry.upcast(parsed.data) : parsed.data as TCurrent
  })

  return {
    collection: options.collection,
    currentVersion: options.currentVersion,
    supportedVersions,
    currentSchema: options.currentSchema,
    schema,
    parse: input => schema.parse(input),
    safeParse: input => schema.safeParse(input),
    parseCurrent: input => options.currentSchema.parse(input),
    safeParseCurrent: input => options.currentSchema.safeParse(input),
  }
}
