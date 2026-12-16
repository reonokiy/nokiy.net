<script setup lang="ts">
import IconRss from '~icons/la/rss-square'
import IconAdmin from '~icons/ri/admin-line'
import IconArrowUp from '~icons/ri/arrow-up-line'
import IconArticle from '~icons/ri/article-line'
import IconCamera from '~icons/ri/camera-3-line'
import IconNotes from '~icons/ri/chat-quote-line'
import IconGithub from '~icons/uil/github-alt'
import { siteNavigation } from '#shared/navigation'

function toTop() {
  window.scrollTo({
    top: 0,
    behavior: 'smooth',
  })
}

const showBackToTop = shallowRef(false)

function updateScrollFlag() {
  const next = window.scrollY > 300
  if (showBackToTop.value !== next)
    showBackToTop.value = next
}

onMounted(() => {
  updateScrollFlag()
  window.addEventListener('scroll', updateScrollFlag, { passive: true })
})

onUnmounted(() => {
  window.removeEventListener('scroll', updateScrollFlag)
})
</script>

<template>
  <header data-markdown-ignore class="vt-header header z-40 relative">
    <NuxtLink
      class="brand-link w-11 h-11 flex items-center justify-center absolute xl:fixed m-5 select-none"
      :to="siteNavigation.home.url"
      :aria-label="siteNavigation.home.label"
    >
      <Logo />
    </NuxtLink>
    <nav class="nav">
      <div class="spacer" />
      <div class="right" print:op0>
        <NuxtLink :to="siteNavigation.blog.url" :title="siteNavigation.blog.label">
          <IconArticle class="nav-icon" aria-hidden="true" />
        </NuxtLink>
        <NuxtLink :to="siteNavigation.notes.url" :title="siteNavigation.notes.label">
          <IconNotes class="nav-icon" aria-hidden="true" />
        </NuxtLink>
        <NuxtLink :to="siteNavigation.photos.url" :title="siteNavigation.photos.label">
          <IconCamera class="nav-icon" aria-hidden="true" />
        </NuxtLink>
        <!-- <NuxtLink to="/chat" title="Let's Chat">
          <div i-ri-chat-1-line />
        </NuxtLink> -->
        <a href="https://github.com/reonokiy" target="_blank" title="GitHub" class="lt-md:hidden">
          <IconGithub class="nav-icon" aria-hidden="true" />
        </a>
        <a :href="siteNavigation.feed.url" target="_blank" :title="siteNavigation.feed.label" class="lt-md:hidden">
          <IconRss class="nav-icon rss-icon" aria-hidden="true" />
        </a>
        <NuxtLink to="/admin/photos" title="Admin" aria-label="Admin" rel="nofollow">
          <IconAdmin class="nav-icon" aria-hidden="true" />
        </NuxtLink>
        <ToggleTheme />
      </div>
    </nav>
  </header>
  <button
    type="button"
    title="Scroll to top"
    aria-label="Scroll to top"
    class="back-to-top fixed right-3 bottom-3 w-10 h-10 hover:op100 rounded-full hover:bg-hex-8883 z-100 print:hidden flex items-center justify-center"
    :class="showBackToTop ? 'is-visible op30' : 'op0! pointer-events-none'"
    @click="toTop()"
  >
    <IconArrowUp class="nav-icon" aria-hidden="true" />
  </button>
</template>

<style scoped>
.nav-icon {
  display: inline-block;
  width: 1.2em;
  height: 1.2em;
  vertical-align: text-bottom;
}

.rss-icon {
  font-size: 1.25rem;
  margin: 0 -0.125rem;
}

.header h1 {
  margin-bottom: 0;
}

.brand-link {
  transition:
    opacity 0.2s ease,
    transform 0.22s var(--ease-spring);
}

.brand-link:active {
  transform: scale(0.92);
}

.brand-link:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 4px;
  border-radius: 4px;
}

.nav {
  padding: 2rem;
  width: 100%;
  display: grid;
  grid-template-columns: auto max-content;
  box-sizing: border-box;
}

.nav > * {
  margin: auto;
}

.nav img {
  margin-bottom: 0;
}

.nav a {
  cursor: pointer;
  text-decoration: none;
  color: inherit;
  transition:
    opacity 0.2s ease,
    transform 0.22s var(--ease-spring);
  opacity: 0.6;
  outline: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.nav a:hover {
  opacity: 1;
  text-decoration-color: inherit;
}

.nav a:active {
  transform: scale(0.88);
}

.nav a:focus-visible {
  opacity: 1;
  outline: 2px solid currentColor;
  outline-offset: 4px;
  border-radius: 4px;
}

.nav .right {
  display: grid;
  grid-gap: 1.2rem;
  grid-auto-flow: column;
}

.nav .right > * {
  margin: auto;
}

.back-to-top {
  transform: translate3d(0, 10px, 0) scale(0.92);
  transition:
    opacity 0.24s var(--ease-out-expo),
    transform 0.32s var(--ease-spring),
    background-color 0.2s ease;
}

.back-to-top.is-visible {
  transform: translate3d(0, 0, 0) scale(1);
}

.back-to-top.is-visible:active {
  transform: translate3d(0, 0, 0) scale(0.9);
}

@media (prefers-reduced-motion: reduce) {
  .brand-link,
  .nav a,
  .back-to-top {
    transition: none;
    transform: none;
  }
}
</style>
