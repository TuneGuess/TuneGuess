<script setup>
import { computed } from 'vue';
import { useGameStore } from '@/stores/game';
import { initialOf } from '@/utils/playerColors';

const game = useGameStore();

const ranking = computed(() => game.gameOver || []);
const winner = computed(() => ranking.value[0]);
// Ordre d'affichage du podium : 2e, 1er, 3e.
const PODIUM = [
  { rank: 2, height: 'h-[120px]', avatar: 'w-[52px] h-[52px] text-[22px]', block: 'bg-[var(--tg-blue-light)]', num: 'text-[30px]' },
  { rank: 1, height: 'h-[168px]', avatar: 'w-16 h-16 text-[26px] shadow-[0_0_0_4px_var(--tg-yellow)]', block: 'bg-[var(--tg-yellow)]', num: 'text-[38px]' },
  { rank: 3, height: 'h-[92px]', avatar: 'w-[52px] h-[52px] text-[22px]', block: 'bg-[#E9A07A]', num: 'text-[28px]' },
];
const podium = computed(() =>
  PODIUM.map((slot) => ({ ...slot, player: ranking.value[slot.rank - 1] })).filter((slot) => slot.player)
);
const others = computed(() => ranking.value.slice(3));
const formatScore = (n) => n.toLocaleString('fr-FR');
const fastest = computed(() => {
  const f = game.fastestAnswer;
  if (!f) return null;
  const seconds = Math.max(f.elapsedMs / 1000, 0.1).toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${f.name}, ${seconds} s${f.track ? ` sur « ${f.track} »` : ''}`;
});
</script>

<template>
  <div class="w-full max-w-[560px] mx-auto px-5 sm:px-8 pt-2 pb-12 flex flex-col gap-6">
    <div class="flex flex-col gap-1">
      <p class="m-0 text-[15px] font-bold text-[var(--tg-muted)]">{{ game.roomName }} · {{ game.settings.maxRounds }} manches</p>
      <h1 class="m-0 text-[40px] leading-none tracking-[-0.04em]">{{ winner ? `${winner.name} gagne !` : 'Partie terminée' }}</h1>
    </div>

    <ol class="grid gap-2 items-end list-none p-0 m-0" :style="{ gridTemplateColumns: `repeat(${podium.length}, minmax(0, 1fr))` }" aria-label="Podium">
      <li v-for="slot in podium" :key="slot.rank" class="flex flex-col items-center gap-2 min-w-0">
        <span class="tg-avatar" :class="slot.avatar" :style="{ background: game.playerColor(slot.player.id) }" aria-hidden="true">{{ initialOf(slot.player.name) }}</span>
        <span class="text-base font-extrabold truncate max-w-full">{{ slot.player.name }}</span>
        <div class="w-full rounded-t-2xl rounded-b-md text-[var(--tg-ink)] flex flex-col items-center justify-center" :class="[slot.height, slot.block]">
          <span class="font-extrabold leading-none" :class="slot.num"><span class="sr-only">Rang </span>{{ slot.rank }}</span>
          <span class="text-[13px] font-bold">{{ formatScore(slot.player.score) }}</span>
        </div>
      </li>
    </ol>

    <ol v-if="others.length" :start="4" class="flex flex-col gap-2 list-none p-0 m-0">
      <li v-for="(p, i) in others" :key="p.id" class="flex items-center gap-3 px-3.5 py-3 rounded-2xl bg-[var(--tg-surface)]">
        <span class="w-5 font-extrabold text-[var(--tg-muted)]">{{ i + 4 }}</span>
        <span class="flex-1 text-base font-bold truncate">{{ p.name }}</span>
        <span class="font-extrabold">{{ formatScore(p.score) }}</span>
      </li>
    </ol>

    <div v-if="fastest" class="px-4 py-3.5 rounded-2xl border-2 border-[var(--tg-line)] flex flex-col gap-1">
      <p class="m-0 text-[13px] font-bold text-[var(--tg-muted)]">Réponse la plus rapide</p>
      <p class="m-0 text-base font-bold">{{ fastest }}</p>
    </div>

    <div class="flex flex-col gap-2.5 mt-2">
      <button type="button" class="btn-primary p-[18px] text-[19px] cursor-pointer" @click="game.dismissGameOver()">
        Rejouer avec le même groupe
      </button>
      <button type="button" class="btn-secondary p-3.5 text-base font-bold cursor-pointer" @click="game.leaveRoom()">
        Retour à l'accueil
      </button>
    </div>
  </div>
</template>
