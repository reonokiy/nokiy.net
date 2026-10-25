import type { H3Event } from 'h3'
import type { OutlineConfig } from './client'
import { OutlineClient } from './client'
import { sha256 } from './core'
import { outlineStore } from './storage'

export function outlineConfig(event: H3Event): OutlineConfig {
  const runtime = useRuntimeConfig(event).outline
  const env = event.context.cloudflare?.env || {}
  return Object.fromEntries(Object.entries(runtime).map(([key, value]) => {
    const name = `NUXT_OUTLINE_${key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}`
    return [key, String(env[name] ?? value)]
  })) as unknown as OutlineConfig
}

export function outlineConfigured(event: H3Event): boolean {
  const config = outlineConfig(event)
  return !!(config.collection && config.apiKey)
}

export async function useOutline(event: H3Event): Promise<OutlineClient> {
  if (event.context.outlineClient)
    return event.context.outlineClient
  const config = outlineConfig(event)
  if (!outlineConfigured(event))
    throw createError({ statusCode: 503, statusMessage: 'Outline integration is not configured' })
  const base = new URL(config.baseUrl)
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash)
    throw createError({ statusCode: 503, statusMessage: 'Invalid Outline base URL' })
  config.baseUrl = base.origin
  const store = await outlineStore(event)
  const namespace = await sha256(`${config.baseUrl}:${config.apiKey}:${config.collection}`)
  const scoped = {
    get: (key: string) => store.get(`${namespace}:${key}`),
    async getMany(keys: string[]) {
      const values = await store.getMany(keys.map(key => `${namespace}:${key}`))
      return new Map([...values].map(([key, value]) => [key.slice(namespace.length + 1), value]))
    },
    set: (key: string, value: string, ttl?: number) => store.set(`${namespace}:${key}`, value, ttl),
  }
  const client = new OutlineClient(config, scoped)
  event.context.outlineClient = client
  return client
}
