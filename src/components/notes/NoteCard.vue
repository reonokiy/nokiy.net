<script setup lang="ts">
import type { NoteItem } from '#shared/atproto'
import IconArrowUpRight from '~icons/ri/arrow-right-up-line'
import IconChat from '~icons/ri/chat-1-line'
import IconReply from '~icons/ri/corner-up-left-line'
import IconForward from '~icons/ri/corner-up-right-line'
import IconHashtag from '~icons/ri/hashtag'
import IconTelegram from '~icons/ri/telegram-2-line'
import { formatDate } from '~/logics'
import { prefetchNoteDetail } from '~/logics/cache'
import { NOTE_INTERACTIVE_SELECTOR, resolveNoteBodyClickAction } from '~/logics/notes'

const props = withDefaults(defineProps<{
  note: NoteItem
  standalone?: boolean
  active?: boolean
  hideReplyQuote?: boolean
  eagerMedia?: boolean
  showKindBadge?: boolean
  showDate?: boolean
}>(), {
  standalone: false,
  active: false,
  hideReplyQuote: false,
  eagerMedia: false,
  showKindBadge: false,
  showDate: true,
})

const emit = defineEmits<{
  selectTag: [tag: string]
}>()

const router = useRouter()
const nuxtApp = useNuxtApp()

const formattedDate = computed(() => {
  if (!props.note.createdAt)
    return ''
  return formatDate(props.note.createdAt, !props.standalone)
})

const isTelegramExternal = computed(() => {
  if (!props.note.externalUrl)
    return false
  try {
    const host = new URL(props.note.externalUrl).hostname.toLowerCase()
    return host === 't.me' || host === 'telegram.me' || host === 'telegram.dog'
  }
  catch {
    return false
  }
})

const hasListTopMeta = computed(() =>
  Boolean(props.showKindBadge || props.note.forwarded || props.note.forwardedFrom),
)

const showReplyQuote = computed(() =>
  Boolean(props.note.replyTo && !props.hideReplyQuote),
)

const isCardNavigable = computed(() => !props.standalone && !props.active)

function warmNoteDetail() {
  if (isCardNavigable.value)
    prefetchNoteDetail(props.note.rkey, nuxtApp)
}

const footerTags = computed(() => {
  if (!props.note.tags.length)
    return []
  const html = props.note.renderedHtml || ''
  if (!html)
    return props.note.tags
  return props.note.tags.filter(tag => !html.includes(`data-note-tag="${tag}"`))
})

const replyPreviewText = computed(() => {
  const preview = props.note.replyToNote
  if (preview?.excerpt)
    return preview.excerpt
  if (preview?.hasMedia)
    return 'Photo'
  return 'Replied note'
})

const dateHeightClass = computed(() => {
  if (hasListTopMeta.value || showReplyQuote.value)
    return 'sm:h-[1.375rem] sm:items-center'
  if (props.note.renderedHtml)
    return 'sm:h-[1.625rem] sm:items-center'
  return 'sm:items-start'
})

const streamAttachmentMarginClass = computed(() => {
  if (props.note.renderedHtml)
    return 'mt-3'
  if (hasListTopMeta.value || showReplyQuote.value)
    return 'mt-2.5'
  return ''
})

function getEventElement(target: EventTarget | null): Element | null {
  if (target instanceof Element)
    return target
  if (target && 'parentElement' in target && target.parentElement instanceof Element)
    return target.parentElement
  return null
}

function hasNonEmptySelection(): boolean {
  const selection = window.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0)
}

function handleBodyClick(event: MouseEvent) {
  const element = getEventElement(event.target)
  const spoiler = element?.closest('.note-spoiler')
  if (spoiler) {
    spoiler.classList.toggle('is-revealed')
    return
  }

  const hashtagLink = element?.closest('a.note-hashtag[data-note-tag]') as HTMLAnchorElement | null
  if (hashtagLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    const tag = hashtagLink.dataset.noteTag
    if (tag) {
      event.preventDefault()
      emit('selectTag', tag)
      return
    }
  }

  const action = resolveNoteBodyClickAction({
    standalone: !isCardNavigable.value,
    path: props.note.path,
    defaultPrevented: event.defaultPrevented,
    button: event.button,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    isInteractiveTarget: Boolean(element?.closest(NOTE_INTERACTIVE_SELECTOR)),
    hasSelectedText: hasNonEmptySelection(),
  })

  if (action === 'navigate')
    void router.push(props.note.path)
  else if (action === 'open-tab')
    window.open(props.note.path, '_blank', 'noopener,noreferrer')
}

function handleBodyAuxClick(event: MouseEvent) {
  if (event.button !== 1)
    return
  const element = getEventElement(event.target)
  if (element?.closest('.note-spoiler'))
    return

  const action = resolveNoteBodyClickAction({
    standalone: !isCardNavigable.value,
    path: props.note.path,
    defaultPrevented: event.defaultPrevented,
    button: event.button,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    isInteractiveTarget: Boolean(element?.closest(NOTE_INTERACTIVE_SELECTOR)),
    hasSelectedText: false,
  })

  if (action === 'open-tab') {
    event.preventDefault()
    window.open(props.note.path, '_blank', 'noopener,noreferrer')
  }
}

function handleBodyKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ')
    return
  const element = getEventElement(event.target)
  const spoiler = element?.closest('.note-spoiler')
  if (!spoiler)
    return
  event.preventDefault()
  spoiler.classList.toggle('is-revealed')
}
</script>

<template>
  <div
    class="note-card"
    :class="!standalone && [
      'sm:grid sm:grid-cols-[4rem_minmax(0,1fr)] sm:gap-4 items-start',
      isCardNavigable && 'group/note cursor-pointer',
    ]"
    @pointerenter="warmNoteDetail"
    @pointerdown="warmNoteDetail"
    @click="handleBodyClick($event)"
    @auxclick="isCardNavigable && handleBodyAuxClick($event)"
    @keydown="handleBodyKeydown($event)"
  >
    <!-- Standalone header -->
    <template v-if="standalone">
      <div class="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm min-h-5 min-w-0">
        <time :datetime="note.createdAt" :title="note.createdAt" class="tabular-nums op50 shrink-0 whitespace-nowrap">{{ formattedDate }}</time>

        <span
          v-if="note.forwarded || note.forwardedFrom"
          class="inline-flex items-center gap-1 min-w-0 max-w-full overflow-hidden px-1.5 py-0.5 rounded bg-zinc-500/10 dark:bg-zinc-400/12 text-xs leading-tight text-zinc-600 dark:text-zinc-300"
          :title="note.forwardedFrom ? `Forwarded from ${note.forwardedFrom}` : 'Forwarded'"
        >
          <IconForward class="inline-block w-[1.05em] h-[1.05em] shrink-0 op80" aria-hidden="true" />
          <template v-if="note.forwardedFrom">
            <span class="op70 shrink-0 whitespace-nowrap">Forwarded from</span>
            <a
              v-if="note.forwardedFromUrl"
              :href="note.forwardedFromUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="min-w-0 truncate font-medium text-inherit hover:underline underline-offset-3 no-underline! border-b-0!"
            >
              {{ note.forwardedFrom }}
            </a>
            <span v-else class="min-w-0 truncate font-medium">{{ note.forwardedFrom }}</span>
          </template>
          <span v-else class="font-medium whitespace-nowrap">Forwarded</span>
        </span>

        <a
          v-if="note.externalUrl"
          :href="note.externalUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-auto shrink-0 whitespace-nowrap inline-flex items-center gap-1 text-inherit op50 hover:op100 no-underline border-b-0! transition-opacity"
        >
          <IconTelegram v-if="isTelegramExternal" class="inline-block w-[1.1em] h-[1.1em]" aria-hidden="true" />
          <IconArrowUpRight v-else class="inline-block w-[1.1em] h-[1.1em]" aria-hidden="true" />
          <span>{{ isTelegramExternal ? 'Telegram' : 'Original' }}</span>
        </a>
      </div>

      <NuxtLink
        v-if="showReplyQuote"
        :to="note.replyToNote?.path || `/notes/${encodeURIComponent(note.replyTo!)}`"
        class="note-reply-quote mb-3 flex items-center gap-2 pl-2.5 py-1 border-0 border-l-2 border-solid border-zinc-300/80 dark:border-zinc-700/80 text-sm text-[var(--fg)] op65 hover:op100 hover:border-zinc-500 dark:hover:border-zinc-500 no-underline! border-b-0! transition-[opacity,border-color] min-w-0 max-w-full"
      >
        <AdaptivePhoto
          v-if="note.replyToNote?.thumbUrl"
          :src="note.replyToNote.thumbUrl"
          :blob-width="400"
          :lossless="false"
          alt=""
          loading="lazy"
          decoding="async"
          img-class="no-preview w-7! h-7! rounded-[3px] object-cover shrink-0 m-0!"
        />
        <IconReply v-else class="w-3.5 h-3.5 shrink-0 op75" aria-hidden="true" />
        <span class="min-w-0 truncate">{{ replyPreviewText }}</span>
      </NuxtLink>

      <div
        v-if="note.renderedHtml"
        class="note-body text-base leading-relaxed text-[var(--fg)] break-words"
        @click="handleBodyClick"
        @keydown="handleBodyKeydown"
        v-html="note.renderedHtml"
      />

      <div v-if="note.media.length" :class="note.renderedHtml ? 'mt-3' : ''">
        <NoteMediaGrid :media="note.media" :eager="eagerMedia" />
      </div>

      <NoteLinkCard
        v-else-if="note.linkCard"
        :card="note.linkCard"
        :class="note.renderedHtml ? 'mt-3' : ''"
      />

      <div
        v-if="footerTags.length"
        class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
      >
        <button
          v-for="tag in footerTags"
          :key="tag"
          type="button"
          class="inline-flex items-center gap-0.5 bg-transparent border-0 p-0 text-sm text-[var(--fg)] op50 hover:op100 cursor-pointer transition-opacity"
          @click="emit('selectTag', tag)"
        >
          <IconHashtag class="inline-block w-[1em] h-[1em] shrink-0" aria-hidden="true" />
          <span>{{ tag }}</span>
        </button>
      </div>
    </template>

    <!-- Stream mode: Left Date Gutter + Content Column -->
    <template v-else>
      <div
        class="shrink-0"
        :class="showDate ? ['mb-1.5 sm:mb-0 flex', dateHeightClass] : 'hidden sm:block'"
      >
        <time
          v-if="showDate && active"
          :datetime="note.createdAt"
          :title="note.createdAt"
          class="inline-block text-sm leading-none tabular-nums text-[var(--fg)] op75 whitespace-nowrap"
        >{{ formattedDate }}</time>
        <NuxtLink
          v-else-if="showDate"
          :to="note.path"
          class="inline-block text-sm leading-none tabular-nums text-[var(--fg)] op45 hover:op95 no-underline border-b-0! transition-opacity whitespace-nowrap"
        >
          <time :datetime="note.createdAt" :title="note.createdAt">{{ formattedDate }}</time>
        </NuxtLink>
      </div>

      <div class="relative min-w-0">
        <div
          v-if="hasListTopMeta"
          class="mb-1.5 min-h-[1.375rem] flex items-center gap-x-2.5 text-xs min-w-0"
        >
          <span v-if="showKindBadge" class="text-[var(--fg)] op45 whitespace-nowrap shrink-0">Note</span>

          <span
            v-if="note.forwarded || note.forwardedFrom"
            class="inline-flex items-center gap-1 min-w-0 max-w-full overflow-hidden px-1.5 py-0.5 rounded bg-zinc-500/10 dark:bg-zinc-400/12 text-[11px] leading-tight text-zinc-600 dark:text-zinc-300"
            :title="note.forwardedFrom ? `Forwarded from ${note.forwardedFrom}` : 'Forwarded'"
          >
            <IconForward class="inline-block w-[1.05em] h-[1.05em] shrink-0 op80" aria-hidden="true" />
            <template v-if="note.forwardedFrom">
              <span class="op70 shrink-0 whitespace-nowrap">Forwarded from</span>
              <a
                v-if="note.forwardedFromUrl"
                :href="note.forwardedFromUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="min-w-0 truncate font-medium text-inherit hover:underline underline-offset-3 no-underline! border-b-0!"
              >
                {{ note.forwardedFrom }}
              </a>
              <span v-else class="min-w-0 truncate font-medium">{{ note.forwardedFrom }}</span>
            </template>
            <span v-else class="font-medium whitespace-nowrap">Forwarded</span>
          </span>

          <a
            v-if="note.externalUrl"
            :href="note.externalUrl"
            target="_blank"
            rel="noopener noreferrer"
            :title="isTelegramExternal ? 'View on Telegram' : 'View original'"
            :aria-label="isTelegramExternal ? 'View on Telegram' : 'Original link'"
            class="ml-auto shrink-0 inline-flex items-center text-[var(--fg)] op30 group-hover/note:op70 hover:op100! no-underline border-b-0! transition-opacity"
          >
            <IconTelegram v-if="isTelegramExternal" class="inline-block w-[1.15em] h-[1.15em]" aria-hidden="true" />
            <IconArrowUpRight v-else class="inline-block w-[1.2em] h-[1.2em]" aria-hidden="true" />
          </a>
        </div>

        <a
          v-else-if="note.externalUrl && (showReplyQuote || note.renderedHtml)"
          :href="note.externalUrl"
          target="_blank"
          rel="noopener noreferrer"
          :title="isTelegramExternal ? 'View on Telegram' : 'View original'"
          :aria-label="isTelegramExternal ? 'View on Telegram' : 'Original link'"
          class="absolute top-0 right-0 inline-flex items-center text-sm text-[var(--fg)] hover:op100! no-underline border-b-0! transition-opacity"
          :class="[
            showReplyQuote ? 'h-[1.375rem]' : 'h-[1.625rem]',
            active ? 'op55' : 'op25 group-hover/note:op70',
          ]"
        >
          <IconTelegram v-if="isTelegramExternal" class="inline-block w-[1.05em] h-[1.05em]" aria-hidden="true" />
          <IconArrowUpRight v-else class="inline-block w-[1.1em] h-[1.1em]" aria-hidden="true" />
        </a>

        <NuxtLink
          v-if="showReplyQuote"
          :to="note.replyToNote?.path || `/notes/${encodeURIComponent(note.replyTo!)}`"
          class="note-reply-quote mb-2 flex items-center gap-2 pl-2.5 py-0.5 min-h-[1.375rem] border-0 border-l-2 border-solid border-zinc-300/80 dark:border-zinc-700/80 text-xs text-[var(--fg)] op60 hover:op100 hover:border-zinc-500 dark:hover:border-zinc-500 no-underline! border-b-0! transition-[opacity,border-color] min-w-0 max-w-full"
          :class="!hasListTopMeta && note.externalUrl ? 'mr-6' : ''"
        >
          <AdaptivePhoto
            v-if="note.replyToNote?.thumbUrl"
            :src="note.replyToNote.thumbUrl"
            :blob-width="400"
            :lossless="false"
            alt=""
            loading="lazy"
            decoding="async"
            img-class="no-preview w-5! h-5! rounded-[3px] object-cover shrink-0 m-0!"
          />
          <IconReply v-else class="w-3.5 h-3.5 shrink-0 op75" aria-hidden="true" />
          <span class="min-w-0 truncate">{{ replyPreviewText }}</span>
        </NuxtLink>

        <div
          v-if="note.renderedHtml"
          class="note-body text-base leading-relaxed transition-colors break-words"
          :class="[
            active ? 'text-[var(--fg-deep)]' : 'text-[var(--fg)] group-hover/note:text-[var(--fg-deep)]',
            !hasListTopMeta && !showReplyQuote && note.externalUrl ? 'pr-6' : '',
          ]"
          v-html="note.renderedHtml"
        />

        <div
          v-if="note.media.length"
          :class="streamAttachmentMarginClass"
        >
          <NoteMediaGrid :media="note.media" :eager="eagerMedia" />
        </div>

        <NoteLinkCard
          v-else-if="note.linkCard"
          :card="note.linkCard"
          :class="streamAttachmentMarginClass"
        />

        <div
          v-if="(!active && note.commentCount) || footerTags.length || (!hasListTopMeta && !showReplyQuote && !note.renderedHtml && note.externalUrl)"
          class="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs op50"
        >
          <NuxtLink
            v-if="!active && note.commentCount"
            :to="note.path"
            class="inline-flex items-center gap-1 text-inherit hover:op100 no-underline border-b-0! transition-opacity whitespace-nowrap"
          >
            <IconChat class="inline-block w-[1.15em] h-[1.15em]" aria-hidden="true" />
            <span>{{ note.commentCount }}</span>
          </NuxtLink>

          <div v-if="footerTags.length" class="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <button
              v-for="tag in footerTags"
              :key="tag"
              type="button"
              class="inline-flex items-center gap-0.5 bg-transparent border-0 p-0 text-xs text-inherit hover:op100 cursor-pointer transition-opacity"
              @click="emit('selectTag', tag)"
            >
              <IconHashtag class="inline-block w-[1em] h-[1em] shrink-0" aria-hidden="true" />
              <span>{{ tag }}</span>
            </button>
          </div>

          <a
            v-if="!hasListTopMeta && !showReplyQuote && !note.renderedHtml && note.externalUrl"
            :href="note.externalUrl"
            target="_blank"
            rel="noopener noreferrer"
            :title="isTelegramExternal ? 'View on Telegram' : 'View original'"
            :aria-label="isTelegramExternal ? 'View on Telegram' : 'Original link'"
            class="ml-auto shrink-0 inline-flex items-center text-inherit hover:op100 no-underline border-b-0! transition-opacity"
            :class="active ? 'op70' : 'op60 group-hover/note:op100'"
          >
            <IconTelegram v-if="isTelegramExternal" class="inline-block w-[1.15em] h-[1.15em]" aria-hidden="true" />
            <IconArrowUpRight v-else class="inline-block w-[1.2em] h-[1.2em]" aria-hidden="true" />
          </a>
        </div>
      </div>
    </template>
  </div>
</template>
