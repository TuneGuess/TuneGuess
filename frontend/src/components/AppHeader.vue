<script setup>
import { useRoute } from 'vue-router';
import { useGameStore } from '@/stores/game';
import logo from '@/assets/Logo.svg';

const route = useRoute();
const game = useGameStore();
</script>

<template>
  <header class="w-full max-w-[1200px] mx-auto px-5 sm:px-8 py-6 sm:py-7 flex flex-wrap gap-4 items-center justify-between">
    <RouterLink to="/" aria-label="TuneGuess, accueil" class="shrink-0">
      <img :src="logo" alt="TuneGuess" class="h-7 sm:h-[34px] w-auto block" />
    </RouterLink>

    <button
      v-if="route.name === 'waiting'"
      type="button"
      class="btn-secondary flex items-center gap-2 px-4 py-2.5 text-[15px] font-bold cursor-pointer"
      @click="game.leaveRoom()"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
      Quitter le salon
    </button>

    <nav v-else class="flex flex-wrap gap-1 text-[15px] font-semibold" aria-label="Navigation principale">
      <RouterLink :to="{ name: 'lobby', hash: '#comment' }" class="px-4 py-2.5 rounded-full hover:bg-[var(--tg-surface)] transition-colors">Comment jouer</RouterLink>
      <RouterLink :to="{ name: 'lobby', hash: '#salons' }" class="px-4 py-2.5 rounded-full hover:bg-[var(--tg-surface)] transition-colors">Salons ouverts</RouterLink>
      <RouterLink
        to="/credits"
        class="px-4 py-2.5 rounded-full transition-colors hover:bg-[var(--tg-surface)]"
        :class="route.name === 'credits' ? 'text-[var(--tg-blue-light)]' : 'text-[var(--tg-muted)]'"
      >Crédits</RouterLink>
      <RouterLink
        to="/legal"
        class="px-4 py-2.5 rounded-full transition-colors hover:bg-[var(--tg-surface)]"
        :class="route.name === 'legal' ? 'text-[var(--tg-blue-light)]' : 'text-[var(--tg-muted)]'"
      >Légal</RouterLink>
    </nav>
  </header>
</template>
