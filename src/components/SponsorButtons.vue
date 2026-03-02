<template>
  <p>
    If you find this blog useful, you can support my work here.
  </p>

  <p flex="~ gap-2 wrap items-center">
    <a
      href="https://github.com/sponsors/reonokiy"
      target="_blank"
      class="group btn-rose inline-block"
    >
      <div
        i-ph-heart-duotone
        group-hover="i-ph-heart-fill text-rose"
        transition-all duration-200 ease-out
      />
      Sponsor on GitHub
    </a>
    <SponsorButtonCollective />
  </p>
</template>
