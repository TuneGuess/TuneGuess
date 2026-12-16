<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useGameStore } from '@/stores/game';
import { initialOf } from '@/utils/playerColors';
import logo from '@/assets/Logo.svg';

const game = useGameStore();
const router = useRouter();

// --- Audio -------------------------------------------------------------
const audioRef = ref(null);
const isPlaying = ref(false);
const currentTime = ref(0);
const duration = ref(0);
const storedVolume = Number(localStorage.getItem('game_volume'));
const volume = ref(Number.isFinite(storedVolume) && localStorage.getItem('game_volume') !== null ? storedVolume : 0.7);
const prevVolume = ref(volume.value || 0.7);

// N'accepte que les URL http(s) ou relatives au site (évite file:, javascript:, vides…).
const safeUrl = (u) => {
  if (!u || typeof u !== 'string') return null;
  try {
    const parsed = new URL(u, window.location.origin);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
};

const previewUrl = computed(() => safeUrl(game.currentTrack?.preview_url));
const coverUrl = computed(() => safeUrl(game.currentTrack?.image));
const volumePct = computed(() => Math.round(volume.value * 100));

watch(volume, (v) => {
  if (audioRef.value) audioRef.value.volume = v;
  localStorage.setItem('game_volume', String(v));
});

watch(
  () => game.currentTrack,
  (track) => {
    currentTime.value = 0;
    duration.value = 0;
    if (!track?.preview_url) {
      isPlaying.value = false;
      return;
    }
    setTimeout(() => {
      const el = audioRef.value;
      if (!el) return;
      el.load();
      el.volume = volume.value;
      el.play().then(() => { isPlaying.value = true; }).catch(() => { isPlaying.value = false; });
    }, 100);
  },
  { immediate: true }
);

function togglePlay() {
  const el = audioRef.value;
  if (!el) return;
  if (isPlaying.value) {
    el.pause();
    isPlaying.value = false;
  } else {
    el.play().then(() => { isPlaying.value = true; }).catch(() => {});
  }
}

function toggleMute() {
  if (volume.value > 0) {
    prevVolume.value = volume.value;
    volume.value = 0;
  } else {
    volume.value = prevVolume.value > 0 ? prevVolume.value : 0.5;
  }
}

function seek(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  if (audioRef.value && duration.value) {
    audioRef.value.currentTime = ((e.clientX - rect.left) / rect.width) * duration.value;
  }
}

// Forme d'onde décorative, stable pour un même morceau ; la partie écoutée est colorée.
const BAR_COUNT = 40;
const bars = computed(() => {
  let seed = [...(game.currentTrack?.name || 'x')].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const played = duration.value ? (currentTime.value / duration.value) * BAR_COUNT : 0;
  return Array.from({ length: BAR_COUNT }, (_, i) => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return { h: 35 + (seed % 66), played: i < played };
  });
});

// --- Compte à rebours ----------------------------------------------------
const now = ref(Date.now());
let ticker = null;
const RING_R = 118;
const RING_C = 2 * Math.PI * RING_R;
const remainingMs = computed(() => (game.roundDeadline ? Math.max(game.roundDeadline - now.value, 0) : 0));
const remainingSec = computed(() => Math.ceil(remainingMs.value / 1000));
const remainingRatio = computed(() => Math.min(remainingMs.value / (game.roundDurationMs || 1), 1));
const ringOffset = computed(() => RING_C * (1 - remainingRatio.value));
// Barème du serveur : de 1000 (tout de suite) à 100 (dernière seconde), arrondi à la dizaine.
const potentialPoints = computed(() => Math.round((100 + 900 * remainingRatio.value) / 10) * 10);

// --- Manche ----------------------------------------------------------------
const revealed = computed(() => !!game.roundState?.canProceed);
const answeredIds = computed(() => new Set(game.roundState?.answeredIds || []));
const isLastRound = computed(() => game.roundInfo.round >= game.roundInfo.maxRounds);
const nameOf = (id) => game.gamePlayers.find((p) => p.id === id)?.name || game.players.find((p) => p.id === id)?.name || '?';

const hint = computed(() => {
  if (revealed.value) return { text: 'Manche terminée', tone: 'text-[var(--tg-text-soft)]' };
  if (game.myPick) return { text: `Réponse envoyée : ${nameOf(game.myPick)}. En attente des autres…`, tone: 'text-[var(--tg-text-soft)]' };
  if (remainingMs.value <= 0) return { text: 'Temps écoulé', tone: 'text-[var(--tg-text-soft)]' };
  return { text: `Réponds maintenant : ${potentialPoints.value} pts`, tone: 'text-[var(--tg-success)]' };
});

function tileClass(player) {
  if (revealed.value) {
    if (game.revealedPlayerIds?.includes(player.id)) return 'border-[var(--tg-success)] bg-[#25381F] text-[#D6F2CC]';
    if (game.myPick === player.id) return 'border-[var(--tg-error)] bg-[var(--tg-surface)] text-[var(--tg-text)]';
    return 'border-[var(--tg-line)] bg-[var(--tg-surface)] text-[var(--tg-text)] opacity-45';
  }
  if (game.myPick === player.id) return 'border-[var(--tg-paper)] bg-[var(--tg-paper)] text-[var(--tg-ink)]';
  if (game.myPick) return 'border-[var(--tg-line)] bg-[var(--tg-surface)] text-[var(--tg-text)] opacity-45';
  return 'border-[var(--tg-line)] bg-[var(--tg-surface)] text-[var(--tg-text)] hover:-translate-y-[3px] hover:border-[var(--tg-blue)]';
}

// Scores figés au début de la manche tant qu'elle dure : une hausse trahirait une bonne réponse.
const scoreRows = computed(() => {
  const start = game.roundStartScores || {};
  const rows = game.players.map((p) => {
    const before = start[p.id] ?? p.score;
    return { ...p, before, shown: revealed.value ? p.score : before, gain: p.score - before };
  });
  const beforeRank = [...rows].sort((a, b) => b.before - a.before).map((r) => r.id);
  const sorted = [...rows].sort((a, b) => b.shown - a.shown);
  const top = Math.max(...sorted.map((r) => r.shown), 1);
  return sorted.map((r, i) => {
    const was = beforeRank.indexOf(r.id);
    return {
      ...r,
      rank: i + 1,
      pct: `${Math.round((r.shown / top) * 100)}%`,
      move: !revealed.value || was === i ? '' : was > i ? 'up' : 'down',
    };
  });
});
const me = computed(() => scoreRows.value.find((r) => r.id === game.myPlayerId));

// --- Révélation ------------------------------------------------------------
const owners = computed(() => game.revealedPlayerIds || []);
const ownerNames = computed(() => owners.value.map(nameOf));
const answerRows = computed(() => {
  const answers = new Map((game.roundState?.answers || []).map((a) => [a.playerId, a]));
  return game.gamePlayers.map((p) => {
    const a = answers.get(p.id);
    const seconds = a ? (a.elapsedMs / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) : '';
    let said = "n'a pas répondu";
    if (a) said = `a dit ${nameOf(a.answerPlayerId)} en ${seconds} s`;
    else if (owners.value.includes(p.id)) said = "c'était son morceau";
    return { ...p, said, correct: !!a?.correct, gain: a?.correct ? `+${a.points}` : owners.value.includes(p.id) && !a ? '—' : '0' };
  });
});

// --- Clavier : 1-9 répondre, Espace lecture, M muet, Entrée manche suivante (hôte) ---
function handleKeydown(e) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  const t = e.target;
  if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || (t.tagName === 'INPUT' && t.type !== 'range'))) return;

  if (e.key === 'Enter') {
    if (game.isHost && game.canHostProceed && !game.loadingRound) {
      e.preventDefault();
      game.nextRound();
    }
    return;
  }
  if ((e.code === 'Space' || e.key === ' ') && previewUrl.value) {
    e.preventDefault();
    togglePlay();
    return;
  }
  if ((e.key === 'm' || e.key === 'M') && previewUrl.value) {
    e.preventDefault();
    toggleMute();
    return;
  }
  if (/^[1-9]$/.test(e.key)) {
    const player = game.gamePlayers[Number(e.key) - 1];
    if (player) {
      e.preventDefault();
      game.submitGuess(player.id);
    }
  }
}

onMounted(() => {
  if (!game.currentTrack) {
    router.replace({ name: 'lobby' });
    return;
  }
  window.addEventListener('keydown', handleKeydown);
  ticker = setInterval(() => { now.value = Date.now(); }, 250);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown);
  clearInterval(ticker);
});
</script>

<template>
  <div v-if="game.currentTrack" class="w-full pb-24 sm:pb-12">
    <header class="w-full max-w-[1280px] mx-auto px-5 sm:px-8 py-5 flex flex-wrap gap-4 items-center justify-between">
      <img :src="logo" alt="TuneGuess" class="h-[22px] sm:h-[26px] w-auto block" />
      <div class="flex items-center gap-3.5 order-3 sm:order-none w-full sm:w-auto">
        <span class="text-[15px] font-bold text-[var(--tg-text-soft)] whitespace-nowrap">Manche {{ game.roundInfo.round }} / {{ game.roundInfo.maxRounds }}</span>
        <div
          v-if="game.roundInfo.maxRounds <= 20"
          class="flex gap-1 flex-1 sm:flex-none"
          role="progressbar"
          :aria-valuenow="game.roundInfo.round"
          :aria-valuemax="game.roundInfo.maxRounds"
          aria-label="Avancement de la partie"
        >
          <span
            v-for="n in game.roundInfo.maxRounds"
            :key="n"
            class="h-1.5 rounded-sm flex-1 sm:flex-none sm:w-[18px]"
            :class="n < game.roundInfo.round ? 'bg-[var(--tg-blue)]' : n === game.roundInfo.round ? 'bg-[var(--tg-paper)]' : 'bg-[var(--tg-line)]'"
          />
        </div>
        <div v-else class="flex-1 sm:w-[200px] h-1.5 rounded-sm bg-[var(--tg-line)]" aria-hidden="true">
          <div class="h-1.5 rounded-sm bg-[var(--tg-blue)]" :style="{ width: `${(game.roundInfo.round / game.roundInfo.maxRounds) * 100}%` }" />
        </div>
      </div>
      <span class="tg-chip-code">{{ game.roomCode }}</span>
    </header>

    <main class="w-full max-w-[1280px] mx-auto px-5 sm:px-8 pt-2 flex flex-wrap gap-7 items-start">
      <div class="flex-[999_1_640px] min-w-0 flex flex-col gap-7">
        <!-- Fin de manche : la réponse -->
        <section
          v-if="revealed"
          class="flex flex-wrap gap-7 items-center p-6 sm:p-8 rounded-[28px] bg-[var(--tg-success)] text-[var(--tg-success-ink)]"
          aria-live="polite"
        >
          <div class="flex flex-none" aria-hidden="true">
            <span
              v-for="(id, i) in owners.slice(0, 2)"
              :key="id"
              class="tg-avatar shadow-[0_0_0_6px_var(--tg-success-ink)]"
              :class="i === 0 ? 'w-[88px] h-[88px] sm:w-28 sm:h-28 text-[40px] sm:text-5xl' : 'w-[60px] h-[60px] sm:w-[72px] sm:h-[72px] text-[26px] sm:text-[30px] mt-10 sm:mt-[52px] -ml-6'"
              :style="{ background: game.playerColor(id) }"
            >{{ initialOf(nameOf(id)) }}</span>
          </div>
          <div class="flex-[1_1_300px] min-w-0 flex flex-col gap-2">
            <p class="m-0 text-base font-extrabold">La réponse</p>
            <h1 class="m-0 text-[40px] sm:text-[52px] leading-none tracking-[-0.04em]">
              {{ owners.length ? `C'était ${ownerNames[0]}` : 'Personne' }}
            </h1>
            <p v-if="ownerNames.length > 1" class="m-0 text-lg font-semibold">
              {{ ownerNames.slice(1).join(', ') }} l'écoute{{ ownerNames.length > 2 ? 'nt' : '' }} aussi : le désigner comptait juste.
            </p>
          </div>
          <div class="flex-[0_1_230px] min-w-0 flex items-center gap-3.5 p-3.5 rounded-[18px] bg-[var(--tg-success-ink)] text-[var(--tg-paper)]">
            <img v-if="coverUrl" :src="coverUrl" alt="" class="w-16 h-16 rounded-xl object-cover flex-none" />
            <div class="min-w-0">
              <p class="m-0 text-[17px] font-extrabold truncate">{{ game.currentTrack.name }}</p>
              <p class="m-0 text-sm text-[#BFD9C7] truncate">{{ game.currentTrack.artists }}</p>
            </div>
          </div>
        </section>

        <!-- Écoute -->
        <section v-if="!revealed || previewUrl" class="flex flex-wrap gap-6 sm:gap-8 items-center p-5 sm:p-7 rounded-[28px] bg-[var(--tg-surface)]">
          <div v-if="!revealed" class="relative w-[150px] h-[150px] sm:w-[248px] sm:h-[248px] flex-none mx-auto sm:mx-0">
            <svg viewBox="0 0 248 248" class="absolute inset-0 w-full h-full" role="img" :aria-label="`${remainingSec} secondes restantes`">
              <circle cx="124" cy="124" :r="RING_R" fill="none" stroke="var(--tg-line)" stroke-width="8" />
              <circle
                cx="124" cy="124" :r="RING_R" fill="none" stroke="var(--tg-blue)" stroke-width="8" stroke-linecap="round"
                :stroke-dasharray="RING_C" :stroke-dashoffset="ringOffset" transform="rotate(-90 124 124)"
                style="transition: stroke-dashoffset 0.25s linear"
              />
            </svg>
            <div class="absolute inset-[11px] sm:inset-[18px] rounded-full overflow-hidden bg-[#E9A07A]">
              <img v-if="coverUrl" :src="coverUrl" alt="" class="w-full h-full object-cover" />
              <template v-else>
                <span class="absolute w-[44%] h-[44%] rounded-full bg-[var(--tg-yellow)] left-[8%] top-[8%]" />
                <span class="absolute w-[60%] h-[60%] rounded-full bg-[var(--tg-lilac)] right-[-6%] bottom-[-6%]" />
              </template>
              <span class="absolute left-1/2 top-1/2 w-[18%] h-[18%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--tg-bg)]" />
            </div>
          </div>

          <div class="flex-[1_1_280px] min-w-0 flex flex-col gap-3.5">
            <div v-if="!revealed" class="flex items-baseline gap-3">
              <span class="text-5xl sm:text-[64px] font-extrabold leading-none tracking-[-0.04em] text-[var(--tg-blue)] tabular-nums">{{ remainingSec }}</span>
              <span class="text-base font-bold text-[var(--tg-muted)]">secondes pour répondre</span>
            </div>
            <div v-if="!revealed" class="flex flex-col gap-1">
              <h1 class="m-0 text-[26px] sm:text-[34px] leading-tight tracking-[-0.03em]">{{ game.currentTrack.name }}</h1>
              <p class="m-0 text-base sm:text-lg text-[var(--tg-text-soft)]">
                {{ game.currentTrack.artists }}<template v-if="game.currentTrack.album"> · {{ game.currentTrack.album }}</template>
              </p>
            </div>

            <template v-if="previewUrl">
              <audio
                ref="audioRef"
                :src="previewUrl"
                @timeupdate="currentTime = $event.target.currentTime"
                @loadedmetadata="duration = $event.target.duration"
                @ended="isPlaying = false"
              />
              <div class="flex items-center gap-3.5">
                <button
                  type="button"
                  :aria-label="isPlaying ? 'Pause' : 'Lecture'"
                  class="w-[52px] h-[52px] flex-none rounded-full grid place-items-center bg-[var(--tg-paper)] text-[var(--tg-ink)] cursor-pointer"
                  @click="togglePlay"
                >
                  <svg v-if="isPlaying" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
                  <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
                </button>
                <div class="flex-1 flex items-center gap-[3px] h-10 cursor-pointer" aria-hidden="true" @click="seek">
                  <span
                    v-for="(b, i) in bars"
                    :key="i"
                    class="flex-1 rounded-sm"
                    :style="{ height: `${b.h}%`, background: b.played ? 'var(--tg-blue)' : '#4A4741' }"
                  />
                </div>
              </div>
              <div class="flex items-center gap-3">
                <button
                  type="button"
                  :aria-label="volume === 0 ? 'Réactiver le son' : 'Couper le son'"
                  class="w-11 h-11 flex-none rounded-full grid place-items-center border-2 border-[var(--tg-line)] text-[var(--tg-text-soft)] cursor-pointer"
                  @click="toggleMute"
                >
                  <svg v-if="volume === 0" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4z" /><path d="M22 9l-6 6M16 9l6 6" /></svg>
                  <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></svg>
                </button>
                <label for="tg-volume" class="sr-only">Volume</label>
                <input
                  id="tg-volume"
                  v-model.number="volume"
                  class="tg-vol flex-1 min-w-0 rounded-sm"
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  :style="{ background: `linear-gradient(to right, var(--tg-blue) 0 ${volumePct}%, var(--tg-line) ${volumePct}% 100%) center / 100% 6px no-repeat` }"
                />
                <span class="w-11 flex-none text-right text-[15px] font-extrabold text-[var(--tg-text-soft)] tabular-nums">{{ volumePct }} %</span>
              </div>
            </template>
            <p v-else class="m-0 px-4 py-3 rounded-xl border-2 border-[var(--tg-line)] text-sm font-bold text-[var(--tg-muted)]">
              Aucun extrait audio disponible pour ce morceau.
            </p>
          </div>
        </section>

        <!-- Qui a répondu quoi (fin de manche) -->
        <section v-if="revealed" class="flex flex-col gap-3.5" aria-labelledby="answers-title">
          <h2 id="answers-title" class="m-0 text-2xl">Qui a répondu quoi</h2>
          <ul class="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5 list-none p-0 m-0">
            <li
              v-for="a in answerRows"
              :key="a.id"
              class="flex items-center gap-3 px-4 py-3.5 rounded-[18px] bg-[var(--tg-surface)] border-2"
              :class="a.correct ? 'border-[var(--tg-success-dark)]' : 'border-[var(--tg-line)]'"
            >
              <span class="tg-avatar w-10 h-10 text-[17px]" :style="{ background: game.playerColor(a.id) }" aria-hidden="true">{{ initialOf(a.name) }}</span>
              <div class="flex-1 min-w-0 flex flex-col gap-0.5">
                <span class="text-[17px] font-extrabold truncate">{{ a.name }}<template v-if="a.id === game.myPlayerId"> (toi)</template></span>
                <span class="text-sm text-[var(--tg-text-soft)]">{{ a.said }}</span>
              </div>
              <span class="text-lg font-extrabold" :class="a.correct ? 'text-[var(--tg-success)]' : 'text-[var(--tg-muted)]'">{{ a.gain }}</span>
            </li>
          </ul>
        </section>

        <!-- Question -->
        <section v-else class="flex flex-col gap-4" aria-labelledby="question-title">
          <div class="flex justify-between items-baseline flex-wrap gap-2">
            <h2 id="question-title" class="m-0 text-[26px] sm:text-[30px] tracking-[-0.03em]">À qui est ce morceau ?</h2>
            <p class="m-0 text-[15px] sm:text-base font-bold" :class="hint.tone" aria-live="polite">{{ hint.text }}</p>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2.5 sm:gap-3">
            <button
              v-for="(player, i) in game.gamePlayers"
              :key="player.id"
              type="button"
              :disabled="!!game.myPick"
              class="relative flex items-center gap-2.5 sm:gap-3.5 p-3 sm:p-[18px] min-h-[72px] sm:min-h-[84px] rounded-[18px] sm:rounded-[20px] text-left border-[3px] transition-transform cursor-pointer disabled:cursor-default"
              :class="tileClass(player)"
              @click="game.submitGuess(player.id)"
            >
              <span class="tg-avatar w-10 h-10 sm:w-12 sm:h-12 text-[17px] sm:text-xl" :style="{ background: game.playerColor(player.id) }" aria-hidden="true">{{ initialOf(player.name) }}</span>
              <span class="text-lg sm:text-xl font-extrabold truncate">{{ player.name }}</span>
              <span v-if="i < 9" class="hidden sm:block absolute top-2.5 right-3 text-xs font-extrabold px-[7px] py-0.5 rounded-md bg-[var(--tg-line)] text-[var(--tg-text-soft)]" aria-hidden="true">{{ i + 1 }}</span>
            </button>
          </div>
        </section>
      </div>

      <!-- Scores / classement -->
      <aside class="flex-[1_1_300px] min-w-0 tg-paper p-6 flex flex-col gap-3.5" :aria-label="revealed ? 'Classement' : 'Scores'">
        <div class="flex justify-between items-baseline gap-3">
          <h2 class="m-0 text-[22px]">{{ revealed ? 'Classement' : 'Scores' }}</h2>
          <span v-if="!revealed && game.roundState" class="text-sm font-bold text-[var(--tg-paper-muted)]">
            {{ game.roundState.answeredCount }} / {{ game.roundState.totalPlayers }} ont répondu
          </span>
        </div>
        <ol class="flex flex-col gap-2.5 list-none p-0 m-0">
          <li
            v-for="r in scoreRows"
            :key="r.id"
            class="flex flex-col gap-1.5 rounded-[14px]"
            :class="revealed && r.id === game.myPlayerId ? 'bg-[var(--tg-paper-2)] px-3 py-2 -mx-3' : ''"
          >
            <div class="flex items-center gap-2.5">
              <span class="w-[22px] text-sm font-extrabold text-[var(--tg-paper-muted)]">{{ r.rank }}</span>
              <span v-if="r.move === 'up'" class="text-[13px] font-extrabold text-[var(--tg-success-dark)]" aria-label="monte">▲</span>
              <span v-else-if="r.move === 'down'" class="text-[13px] font-extrabold text-[var(--tg-error-ink)]" aria-label="descend">▼</span>
              <span class="w-3 h-3 rounded-full shadow-[0_0_0_2px_var(--tg-ink)] flex-none" :style="{ background: game.playerColor(r.id) }" aria-hidden="true" />
              <span class="flex-1 text-base font-bold truncate">
                {{ r.name }}<span v-if="r.connected === false" class="text-xs font-semibold text-[var(--tg-paper-muted)]"> (reconnexion…)</span>
              </span>
              <svg v-if="!revealed && answeredIds.has(r.id)" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--tg-success-dark)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="a répondu"><path d="M5 12l5 5 9-10" /></svg>
              <span v-if="revealed && r.gain > 0" class="text-[13px] font-extrabold text-[var(--tg-success-dark)]">+{{ r.gain }}</span>
              <span class="text-base font-extrabold min-w-[52px] text-right tabular-nums">{{ r.shown }}</span>
            </div>
            <div v-if="!revealed" class="h-2 rounded bg-[var(--tg-paper-2)] ml-8" aria-hidden="true">
              <div class="h-2 rounded bg-[var(--tg-ink)] transition-[width] duration-500" :style="{ width: r.pct }" />
            </div>
          </li>
        </ol>

        <template v-if="game.isHost">
          <button
            type="button"
            class="btn-primary mt-2 flex justify-center items-center gap-2.5 p-[18px] text-[19px] cursor-pointer"
            :disabled="!game.canHostProceed || game.loadingRound"
            @click="game.nextRound()"
          >
            {{ game.loadingRound ? 'Chargement du morceau…' : isLastRound ? 'Voir le podium' : 'Manche suivante' }}
            <svg v-if="!game.loadingRound" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </button>
          <p class="mt-[-4px] mb-0 text-center text-[13px] text-[var(--tg-paper-muted)]">
            {{ revealed ? 'Entrée pour enchaîner · les autres attendent l’hôte' : 'Disponible quand tout le monde a répondu ou à 0 s' }}
          </p>
        </template>
        <p v-else class="mt-2 mb-0 p-4 rounded-full text-center font-bold bg-[var(--tg-paper-2)]">
          {{ revealed ? 'En attente de l’hôte…' : 'La réponse arrive à la fin du temps' }}
        </p>
      </aside>
    </main>

    <!-- Mobile : ton rang et ton score toujours visibles -->
    <div
      v-if="me"
      class="sm:hidden fixed left-4 right-4 bottom-4 z-20 px-[18px] py-3.5 rounded-[20px] bg-[var(--tg-paper)] text-[var(--tg-ink)] flex items-center justify-between shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
    >
      <div class="flex items-center gap-2.5">
        <span class="tg-avatar w-[34px] h-[34px]" :style="{ background: game.playerColor(me.id) }" aria-hidden="true">{{ initialOf(me.name) }}</span>
        <div class="flex flex-col">
          <span class="text-[15px] font-extrabold">{{ me.name }} · {{ me.rank }}<sup>{{ me.rank === 1 ? 'er' : 'e' }}</sup></span>
          <span v-if="game.roundState" class="text-[13px] text-[var(--tg-paper-muted)]">{{ game.roundState.answeredCount }} / {{ game.roundState.totalPlayers }} ont répondu</span>
        </div>
      </div>
      <span class="text-[22px] font-extrabold tabular-nums">{{ me.shown }}</span>
    </div>
  </div>
</template>
