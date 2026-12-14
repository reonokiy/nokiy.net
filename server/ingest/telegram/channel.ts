export function normalizeTelegramUsername(raw?: string): string | undefined {
  const trimmed = raw?.trim().replace(/^@/, '').toLowerCase()
  return trimmed || undefined
}

export function isAllowedTelegramChat(
  chat: { id?: number | string, username?: string } | undefined,
  config: { telegramChannelId?: string, telegramChannelUsername?: string },
): boolean {
  if (!chat?.id)
    return false
  if (config.telegramChannelId)
    return String(chat.id) === config.telegramChannelId
  const expectedUsername = normalizeTelegramUsername(config.telegramChannelUsername)
  if (expectedUsername)
    return normalizeTelegramUsername(chat.username) === expectedUsername
  return true
}
