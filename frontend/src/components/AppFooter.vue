<template>
  <footer class="w-full mt-auto border-t-2 border-[#26241F] px-6 py-6 text-center text-sm text-[var(--tg-muted)]">
    <p class="flex flex-wrap justify-center gap-x-2 gap-y-1">
      <span>TuneGuess · devinez qui écoute quoi</span>
      <span aria-hidden="true">·</span>
      <RouterLink to="/credits" class="text-[var(--tg-text-soft)] hover:text-[var(--tg-blue-light)]">Crédits</RouterLink>
      <span aria-hidden="true">·</span>
      <RouterLink to="/legal" class="text-[var(--tg-text-soft)] hover:text-[var(--tg-blue-light)]">Mentions légales</RouterLink>
      <span aria-hidden="true">·</span>
      <RouterLink to="/legal#confidentialite" class="text-[var(--tg-text-soft)] hover:text-[var(--tg-blue-light)]">Règles de confidentialité</RouterLink>
    </p>
  </footer>
</template>
