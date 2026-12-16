<script setup>
defineProps({
  eyebrow: { type: String, default: 'TuneGuess' },
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  loading: { type: Boolean, default: false },
  error: { type: String, default: null },
});
</script>

<template>
  <div class="w-full max-w-[1200px] mx-auto px-5 sm:px-8 pt-2 sm:pt-6 pb-16 flex flex-col gap-10 sm:gap-12">
    <header class="flex flex-col gap-3 max-w-3xl">
      <RouterLink
        to="/"
        class="self-start inline-flex items-center gap-2 text-[15px] font-bold text-[var(--tg-muted)] hover:text-[var(--tg-text)] transition-colors"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        Retour à l'accueil
      </RouterLink>
      <p class="m-0 mt-4 text-[15px] font-bold text-[var(--tg-blue)]">{{ eyebrow }}</p>
      <h1 class="m-0 text-[44px] sm:text-[64px] leading-[0.95] tracking-[-0.045em]">{{ title }}</h1>
      <p v-if="subtitle" class="m-0 text-lg sm:text-xl leading-relaxed text-[var(--tg-text-soft)]">{{ subtitle }}</p>
      <slot name="meta" />
    </header>

    <div v-if="loading" class="p-8 rounded-3xl bg-[var(--tg-surface)] flex flex-col gap-4" aria-busy="true" aria-label="Chargement">
      <div class="h-5 w-1/3 rounded-full bg-[var(--tg-line)] animate-pulse" />
      <div class="h-3.5 w-full rounded-full bg-[var(--tg-line)] animate-pulse" />
      <div class="h-3.5 w-5/6 rounded-full bg-[var(--tg-line)] animate-pulse" />
      <div class="h-3.5 w-4/6 rounded-full bg-[var(--tg-line)] animate-pulse" />
    </div>

    <p v-else-if="error" role="alert" class="m-0 px-5 py-4 rounded-2xl bg-[#FFE3EA] text-[#7A1E36] font-bold">
      {{ error }}
    </p>

    <slot v-else />
  </div>
</template>
