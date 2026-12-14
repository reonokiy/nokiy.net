export interface TelegramChat {
  id: number | string
  type: 'private' | 'group' | 'supergroup' | 'channel' | string
  title?: string
  username?: string
}

export interface TelegramMessageEntity {
  type: string
  offset: number
  length: number
  url?: string
  language?: string
  custom_emoji_id?: string
}

export interface TelegramPhotoSize {
  file_id: string
  file_unique_id: string
  width: number
  height: number
  file_size?: number
}

export interface TelegramVideo {
  file_id: string
  file_unique_id: string
  width: number
  height: number
  duration: number
  thumbnail?: TelegramPhotoSize
  file_name?: string
  mime_type?: string
  file_size?: number
}

export interface TelegramAnimation {
  file_id: string
  file_unique_id: string
  width: number
  height: number
  duration: number
  thumbnail?: TelegramPhotoSize
  file_name?: string
  mime_type?: string
  file_size?: number
}

export interface TelegramAudio {
  file_id: string
  file_unique_id: string
  duration: number
  performer?: string
  title?: string
  file_name?: string
  mime_type?: string
  file_size?: number
  thumbnail?: TelegramPhotoSize
}

export interface TelegramVoice {
  file_id: string
  file_unique_id: string
  duration: number
  mime_type?: string
  file_size?: number
}

export interface TelegramDocument {
  file_id: string
  file_unique_id: string
  thumbnail?: TelegramPhotoSize
  file_name?: string
  mime_type?: string
  file_size?: number
}

export interface TelegramMessageOrigin {
  type: 'user' | 'hidden_user' | 'chat' | 'channel' | string
  date?: number
  sender_user?: { first_name?: string, last_name?: string, username?: string }
  sender_user_name?: string
  sender_chat?: TelegramChat
  chat?: TelegramChat
  message_id?: number
  author_signature?: string
}

export interface TelegramLinkPreviewOptions {
  is_disabled?: boolean
  url?: string
}

export interface TelegramMessage {
  message_id: number
  date: number
  edit_date?: number
  chat: TelegramChat
  media_group_id?: string
  text?: string
  entities?: TelegramMessageEntity[]
  caption?: string
  caption_entities?: TelegramMessageEntity[]
  photo?: TelegramPhotoSize[]
  video?: TelegramVideo
  animation?: TelegramAnimation
  audio?: TelegramAudio
  voice?: TelegramVoice
  document?: TelegramDocument
  reply_to_message?: TelegramMessage
  forward_origin?: TelegramMessageOrigin
  forward_from?: { first_name?: string, last_name?: string, username?: string }
  forward_from_chat?: TelegramChat
  forward_from_message_id?: number
  forward_sender_name?: string
  forward_date?: number
  link_preview_options?: TelegramLinkPreviewOptions
}

export interface TelegramUpdate {
  update_id: number
  channel_post?: TelegramMessage
  edited_channel_post?: TelegramMessage
}

export interface TelegramFileInfo {
  file_id: string
  file_unique_id: string
  file_size?: number
  file_path?: string
}
