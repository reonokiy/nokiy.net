export interface AdminUser {
  sub: string
  email?: string
  emailVerified?: boolean
  name?: string
  preferredUsername?: string
  picture?: string
}

export interface AdminSessionResponse {
  enabled: boolean
  authenticated: boolean
  user: AdminUser | null
}

export interface PhotoMetadataUpdateInput {
  slug?: string
  caption?: string
  location?: string
  takenAt?: string
  tags?: string[]
  lang?: string
  camera?: string
  lens?: string
  focalLength?: string
  aperture?: string
  shutter?: string
  iso?: number | null
}
