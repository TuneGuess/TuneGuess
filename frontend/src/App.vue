<script setup>
import { computed, onMounted, watch } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { useGameStore } from '@/stores/game';
import AppHeader from '@/components/AppHeader.vue';
import AppFooter from '@/components/AppFooter.vue';

const router = useRouter();
const route = useRoute();
const game = useGameStore();
const isGame = computed(() => route.name === 'game');
const isWide = computed(() => ['lobby', 'waiting', 'game', 'credits', 'legal'].includes(route.name));

onMounted(() => {
  game.initFromRoute(router);
});

watch(
  () => route.query.room,
  (newRoom) => {
    if (newRoom) {
      const code = newRoom.toUpperCase();
      game.pendingInviteCode = code;
      game.joinCodeInput = code;

      if (newRoom !== code) {
        router.replace({ name: 'lobby', query: { room: code } });
      }
    }
  },
  { immediate: true }
);
</script>

<template>
  <div class="min-h-screen flex flex-col items-center font-[Unageo] bg-[var(--tg-bg)] text-[var(--tg-text)]">
    <AppHeader v-if="!isGame" />
    <!-- Accueil, salon et partie gèrent leur propre largeur ; les pages de contenu gardent une colonne. -->
    <main
      class="w-full flex-1 flex flex-col"
      :class="isWide ? '' : 'max-w-5xl px-4 sm:px-6'"
    >
      <RouterView v-slot="{ Component }">
        <Transition name="page" mode="out-in">
          <component :is="Component" :key="route.path" />
        </Transition>
      </RouterView>
    </main>
    <AppFooter v-if="!isGame && route.name !== 'waiting'" />
  </div>
</template>
