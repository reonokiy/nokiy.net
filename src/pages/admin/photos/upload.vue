<script setup lang="ts">
import { ensureAdminSession } from '~/logics/admin-auth'

useHead({
  title: 'Upload photos - Admin - Nokiy',
})

await ensureAdminSession()
</script>

<template>
  <AdminShell active-tab="upload">
    <PhotoUploadForm />

    <div class="mt-8">
      <BackLink to="/admin/photos" label="Back to photos" />
    </div>
  </AdminShell>
</template>
