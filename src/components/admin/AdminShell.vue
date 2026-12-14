<script setup lang="ts">
import IconUser from '~icons/ri/user-3-line'
import { useAdminAuth } from '~/logics/admin-auth'

defineProps<{
  activeTab: 'photos' | 'upload'
}>()

const route = useRoute()
const adminAuth = useAdminAuth()
</script>

<template>
  <section class="admin-shell mx-auto w-full max-w-[var(--prose-max-width)] text-base font-sans text-[var(--fg)] slide-enter-content">
    <div
      v-if="!adminAuth.initialized && !adminAuth.authenticated"
      class="rounded-md border border-zinc-200 dark:border-zinc-800 px-5 py-2"
    >
      <PageLoading variant="session" label="Checking session" />
    </div>

    <div
      v-else-if="!adminAuth.authenticated"
      class="rounded-md border border-zinc-200 dark:border-zinc-800 px-5 py-6 space-y-4"
    >
      <template v-if="adminAuth.enabled">
        <p class="m-0 text-sm text-zinc-700 dark:text-zinc-300">
          Sign in with your operator account to upload and manage photos.
        </p>
        <div class="flex flex-wrap items-center gap-4">
          <a
            :href="adminAuth.getLoginUrl(route.fullPath)"
            class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md border border-zinc-800 dark:border-zinc-200 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium font-sans no-underline hover:opacity-90 transition-opacity"
          >
            <IconUser class="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign in with id.nokiy.net</span>
          </a>
          <BackLink to="/photos" label="Back to photos" />
        </div>
      </template>
      <template v-else>
        <p class="m-0 text-sm font-sans text-zinc-500 dark:text-zinc-400">
          Admin sign-in is not configured.
        </p>
        <div>
          <BackLink to="/" label="Back to home" />
        </div>
      </template>
    </div>

    <slot v-else />
  </section>
</template>

<style>
.admin-shell {
  --fg-light: #888;
  --fg: #555;
  --fg-deep: #222;
  --fg-deeper: #000;
}

html.dark .admin-shell {
  --fg-light: #888;
  --fg: #bbb;
  --fg-deep: #ddd;
  --fg-deeper: #fff;
}
</style>
