<template>
  <div
    class="reading-progress print:hidden"
    aria-hidden="true"
  />
</template>

<style>
.reading-progress {
  display: none;
}

@keyframes reading-progress-fill {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}

@supports (animation-timeline: scroll()) {
  @media (prefers-reduced-motion: no-preference) {
    .reading-progress {
      display: block;
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 1.5px;
      z-index: 45;
      pointer-events: none;
      background-color: var(--c-fg-deeper, currentColor);
      opacity: 0.42;
      transform-origin: left center;
      transform: scaleX(0);
      will-change: transform;
      animation: reading-progress-fill linear both;
      animation-timeline: scroll(root block);
    }

    html.vt-nav .reading-progress,
    html.theme-transition .reading-progress {
      opacity: 0;
    }
  }
}
</style>
