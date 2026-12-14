import type { TelegramMessage, TelegramMessageEntity } from './types'
import { TELEGRAM_NOTE_RKEY_PREFIX } from '../../../shared/atproto'
import { sanitizeExternalUrl } from '../../infra/security'

interface EntityNode {
  entity?: TelegramMessageEntity
  start: number
  end: number
  children: EntityNode[]
}

function buildEntityTree(textLength: number, entities: TelegramMessageEntity[]): EntityNode {
  const valid = entities
    .filter(e =>
      typeof e.offset === 'number'
      && typeof e.length === 'number'
      && e.offset >= 0
      && e.length > 0
      && e.offset + e.length <= textLength,
    )
    .sort((a, b) => a.offset - b.offset || b.length - a.length)

  const root: EntityNode = { start: 0, end: textLength, children: [] }
  const stack: EntityNode[] = [root]

  for (const entity of valid) {
    const start = entity.offset
    const end = entity.offset + entity.length

    while (stack.length > 1 && start >= stack[stack.length - 1]!.end)
      stack.pop()

    const parent = stack[stack.length - 1]!
    // Skip entities that partially overlap parent boundaries to avoid UTF-16 corruption
    if (end > parent.end)
      continue

    const prevSibling = parent.children[parent.children.length - 1]
    if (prevSibling && start < prevSibling.end)
      continue

    const node: EntityNode = { entity, start, end, children: [] }
    parent.children.push(node)
    stack.push(node)
  }

  return root
}

function formatInlineCode(raw: string): string {
  const maxRun = Math.max(0, ...(raw.match(/`+/g) || []).map(m => m.length))
  const fence = '`'.repeat(maxRun + 1)
  const needsPad = raw.startsWith('`') || raw.endsWith('`')
  return needsPad ? `${fence} ${raw} ${fence}` : `${fence}${raw}${fence}`
}

function formatFencedPre(raw: string, language?: string): string {
  const clean = raw.replace(/\n$/, '')
  const maxRun = Math.max(2, ...(clean.match(/`+/g) || []).map(m => m.length))
  const fence = '`'.repeat(maxRun + 1)
  const lang = (language || '').replace(/[^\w+-]/g, '').slice(0, 32)
  return `\n\n${fence}${lang}\n${clean}\n${fence}\n\n`
}

function renderNode(text: string, node: EntityNode, tags: Set<string>): string {
  const entity = node.entity
  if (entity?.type === 'pre')
    return formatFencedPre(text.slice(node.start, node.end), entity.language)
  if (entity?.type === 'code')
    return formatInlineCode(text.slice(node.start, node.end))

  let cursor = node.start
  let inner = ''
  for (const child of node.children) {
    if (child.start > cursor)
      inner += text.slice(cursor, child.start)
    inner += renderNode(text, child, tags)
    cursor = child.end
  }
  if (cursor < node.end)
    inner += text.slice(cursor, node.end)

  if (!entity)
    return inner

  switch (entity.type) {
    case 'bold':
      return inner.trim() ? `**${inner}**` : inner
    case 'italic':
      return inner.trim() ? `*${inner}*` : inner
    case 'strikethrough':
      return inner.trim() ? `~~${inner}~~` : inner
    case 'spoiler':
      return inner.trim() ? `||${inner}||` : inner
    case 'blockquote':
    case 'expandable_blockquote': {
      const quoted = inner
        .trimEnd()
        .split('\n')
        .map(line => `> ${line}`)
        .join('\n')
      return `\n\n${quoted}\n\n`
    }
    case 'text_link': {
      const safeUrl = sanitizeExternalUrl(entity.url)
      if (!safeUrl)
        return inner
      // Telegram channels often embed an invisible LRM/zero-width Instant View link (t.me/iv?url=...)
      const visibleText = inner.replace(/[\s\u200B-\u200F\u2060]|&(?:lrm|rlm|zwj|zwnj);/gi, '')
      if (!visibleText)
        return ''
      const safeLabel = inner.replace(/[[\]]/g, '\\$&')
      return `[${safeLabel}](${safeUrl})`
    }
    case 'hashtag': {
      const tag = inner.trim().replace(/^#/, '').toLowerCase()
      if (tag && tag.length <= 64)
        tags.add(tag)
      return inner
    }
    default:
      return inner
  }
}

export function extractHashtagsFromText(text: string): string[] {
  const tags = new Set<string>()
  for (const match of text.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_-]{1,64})(?![\p{L}\p{N}_-])/gu)) {
    const tag = match[1]?.trim().toLowerCase()
    if (tag)
      tags.add(tag)
  }
  return [...tags]
}

export function telegramEntitiesToMarkdown(
  rawText: string,
  entities: TelegramMessageEntity[] = [],
): { markdown: string, tags: string[] } {
  const text = rawText.replace(/\r\n?/g, '\n')
  if (!text)
    return { markdown: '', tags: [] }

  const tags = new Set<string>()
  const tree = buildEntityTree(text.length, entities)
  const markdown = renderNode(text, tree, tags)
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  for (const fallbackTag of extractHashtagsFromText(text))
    tags.add(fallbackTag)

  return { markdown, tags: [...tags] }
}

export interface TelegramForwardedInfo {
  forwarded: boolean
  forwardedFrom?: string
  forwardedFromUrl?: string
}

export function extractForwardedInfo(msg: TelegramMessage): TelegramForwardedInfo {
  const origin = msg.forward_origin
  if (origin) {
    if (origin.type === 'channel' || origin.type === 'chat') {
      const chat = origin.chat || origin.sender_chat
      const from = chat?.title?.trim()
        || (chat?.username ? `@${chat.username.replace(/^@/, '')}` : undefined)
      const url = origin.type === 'channel' && typeof origin.message_id === 'number' && origin.message_id > 0
        ? buildTelegramPublicUrl(chat?.username, origin.message_id)
        : undefined
      return {
        forwarded: true,
        ...(from ? { forwardedFrom: from.slice(0, 128) } : {}),
        ...(url ? { forwardedFromUrl: url } : {}),
      }
    }
    if (origin.type === 'user' && origin.sender_user) {
      const name = [origin.sender_user.first_name, origin.sender_user.last_name]
        .filter(Boolean)
        .join(' ')
        .trim()
      const from = name || (origin.sender_user.username ? `@${origin.sender_user.username.replace(/^@/, '')}` : undefined)
      return {
        forwarded: true,
        ...(from ? { forwardedFrom: from.slice(0, 128) } : {}),
      }
    }
    const hiddenName = origin.sender_user_name?.trim()
    return {
      forwarded: true,
      ...(hiddenName ? { forwardedFrom: hiddenName.slice(0, 128) } : {}),
    }
  }

  if (msg.forward_from_chat) {
    const from = msg.forward_from_chat.title?.trim()
      || (msg.forward_from_chat.username ? `@${msg.forward_from_chat.username.replace(/^@/, '')}` : undefined)
    const url = typeof msg.forward_from_message_id === 'number' && msg.forward_from_message_id > 0
      ? buildTelegramPublicUrl(msg.forward_from_chat.username, msg.forward_from_message_id)
      : undefined
    return {
      forwarded: true,
      ...(from ? { forwardedFrom: from.slice(0, 128) } : {}),
      ...(url ? { forwardedFromUrl: url } : {}),
    }
  }

  if (msg.forward_from) {
    const name = [msg.forward_from.first_name, msg.forward_from.last_name]
      .filter(Boolean)
      .join(' ')
      .trim()
    const from = name || (msg.forward_from.username ? `@${msg.forward_from.username.replace(/^@/, '')}` : undefined)
    return {
      forwarded: true,
      ...(from ? { forwardedFrom: from.slice(0, 128) } : {}),
    }
  }

  if (msg.forward_sender_name?.trim()) {
    return {
      forwarded: true,
      forwardedFrom: msg.forward_sender_name.trim().slice(0, 128),
    }
  }

  if (typeof msg.forward_date === 'number' && msg.forward_date > 0)
    return { forwarded: true }

  return { forwarded: false }
}

export function extractForwardedFrom(msg: TelegramMessage): string | undefined {
  return extractForwardedInfo(msg).forwardedFrom
}

export function buildTelegramChannelRkey(channelId: string | number, messageId: number): string {
  const cleanChatId = String(channelId).trim().replace(/^-/, '').replace(/[^\w.:-]/g, '')
  return `${TELEGRAM_NOTE_RKEY_PREFIX}${cleanChatId}-${messageId}`.slice(0, 128)
}

export function buildTelegramPublicUrl(username: string | undefined, messageId: number): string | undefined {
  const clean = username?.trim().replace(/^@/, '')
  if (!clean || !/^\w{3,64}$/.test(clean))
    return undefined
  return `https://t.me/${clean}/${messageId}`
}
