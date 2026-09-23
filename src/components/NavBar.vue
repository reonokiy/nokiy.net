<script setup lang="ts">
import IconRss from '~icons/la/rss-square'
import IconArrowUp from '~icons/ri/arrow-up-line'
import IconArticle from '~icons/ri/article-line'
import IconCamera from '~icons/ri/camera-3-line'
import IconFilm from '~icons/ri/film-line'
import IconGithub from '~icons/uil/github-alt'

function toTop() {
  window.scrollTo({
    top: 0,
    behavior: 'smooth',
  })
}

const { y: scroll } = useWindowScroll()
const route = useRoute()
</script>

<template>
  <header data-markdown-ignore class="header z-40" :class="route.path === '/watch' ? 'fixed inset-x-0 top-0' : 'relative'">
    <RouterLink
      class="w-10 h-10 absolute xl:fixed m-5 select-none outline-none"
      to="/"
      focusable="false"
    >
      <Logo />
    </RouterLink>
    <button
      title="Scroll to top"
      fixed right-3 bottom-3 w-10 h-10 hover:op100 rounded-full
      hover-bg-hex-8883 transition duration-300 z-100 print:hidden
      :class="scroll > 300 ? 'op30' : 'op0! pointer-events-none'"
      @click="toTop()"
    >
      <IconArrowUp class="nav-icon" aria-hidden="true" />
    </button>
    <nav class="nav">
      <div class="spacer" />
      <div class="right" print:op0 :style="route.path === '/watch' ? { color: 'white' } : {}">
        <RouterLink to="/posts" title="Blog">
          <IconArticle class="nav-icon" aria-hidden="true" />
        </RouterLink>
        <RouterLink to="/photos" title="Photos">
          <IconCamera class="nav-icon" aria-hidden="true" />
        </RouterLink>
        <RouterLink to="/watch" title="Watch">
          <IconFilm class="nav-icon" aria-hidden="true" />
        </RouterLink>
        <!-- <RouterLink to="/chat" title="Let's Chat">
          <div i-ri-chat-1-line />
        </RouterLink> -->
        <a href="https://github.com/reonokiy" target="_blank" title="GitHub" class="lt-md:hidden">
          <IconGithub class="nav-icon" aria-hidden="true" />
        </a>
        <a href="/feed.xml" target="_blank" title="RSS" class="lt-md:hidden">
          <IconRss class="nav-icon rss-icon" aria-hidden="true" />
        </a>
        <ToggleTheme />
      </div>
    </nav>
  </header>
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

.logo {
  position: absolute;
  top: 1.5rem;
  left: 1.5rem;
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
  transition: opacity 0.2s ease;
  opacity: 0.6;
  outline: none;
}

.nav a:hover {
  opacity: 1;
  text-decoration-color: inherit;
}

.nav .right {
  display: grid;
  grid-gap: 1.2rem;
  grid-auto-flow: column;
}

.nav .right > * {
  margin: auto;
}
</style>
