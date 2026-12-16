<script setup>
import { computed, onMounted, ref } from 'vue';
import { useGameStore } from '@/stores/game';
import CreateRoomModal from '@/components/CreateRoomModal.vue';
import { colorAt } from '@/utils/playerColors';

const game = useGameStore();
const showCreateModal = ref(false);
const nameInputRef = ref(null);
const joinCodeInputRef = ref(null);

const SERVICES = ['YouTube Music', 'ListenBrainz', 'Jellyfin', 'Spotify', 'Last.fm'];

const playerName = computed({
  get: () => game.name,
  set: (v) => game.setName(v),
});

const roomErrorText = computed(() =>
  typeof game.roomError === 'object' ? game.roomError?.message : game.roomError
);

onMounted(() => {
  if (!game.name.trim()) nameInputRef.value?.focus();
});

function onNameEnter() {
  if (game.pendingInviteCode) game.joinFromInvite();
  else if (game.joinCodeInput.trim()) game.joinRoom();
  else joinCodeInputRef.value?.focus();
}

function onCodeInput(e) {
  game.joinCodeInput = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

function onCreate(name) {
  game.createRoom(name);
  showCreateModal.value = false;
}

function roomDots(room) {
  return Array.from({ length: Math.min(room.playerCount, 4) }, (_, i) => colorAt(i));
}
</script>

<template>
  <div class="w-full max-w-[1200px] mx-auto px-5 sm:px-8 pt-2 sm:pt-6 pb-16 flex flex-col gap-16 sm:gap-[72px]">
    <section class="flex flex-wrap gap-10 lg:gap-12 items-center">
      <div class="flex-[999_1_520px] min-w-0 flex flex-col gap-6">
        <p class="self-start inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[var(--tg-surface-2)] text-sm font-bold text-[var(--tg-blue-light)]">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
          Blind test entre amis, avec vos musiques
        </p>
        <h1 class="m-0 text-[52px] sm:text-[72px] lg:text-[88px] leading-[0.95] tracking-[-0.045em] font-extrabold">
          À qui est<br>ce <span class="text-[var(--tg-blue)]">morceau</span>&nbsp;?
        </h1>
        <p class="m-0 text-lg sm:text-xl leading-relaxed text-[var(--tg-text-soft)] max-w-[520px]">
          Chacun connecte son compte. Un extrait tiré de l'écoute d'un joueur passe : trouvez de qui il vient, le plus vite possible.
        </p>
        <ul class="flex flex-wrap gap-2 text-sm font-semibold text-[var(--tg-text-soft)] list-none p-0 m-0" aria-label="Services compatibles">
          <li v-for="s in SERVICES" :key="s" class="px-3.5 py-2 border-2 border-[var(--tg-line)] rounded-full">{{ s }}</li>
        </ul>
      </div>

      <div class="flex-[1_1_380px] min-w-0 tg-paper tg-paper-shadow p-6 sm:p-8 flex flex-col gap-5">
        <div
          v-if="game.pendingInviteCode"
          class="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[var(--tg-paper-2)] text-[15px] font-semibold"
        >
          <span>Tu es invité dans le salon <strong class="tracking-[0.18em]">{{ game.pendingInviteCode }}</strong></span>
        </div>

        <div class="flex flex-col gap-2">
          <label for="pseudo" class="text-sm font-bold">Ton pseudo</label>
          <input
            id="pseudo"
            ref="nameInputRef"
            v-model="playerName"
            :maxlength="game.MAX_NAME_LENGTH"
            placeholder="Ex. Léa"
            autocomplete="nickname"
            class="tg-field text-xl font-bold px-[18px] py-3.5"
            @keyup.enter="onNameEnter"
          />
        </div>

        <div class="flex flex-col gap-2">
          <label for="code" class="text-sm font-bold">Code du salon</label>
          <div class="flex gap-2.5">
            <input
              id="code"
              ref="joinCodeInputRef"
              :value="game.joinCodeInput"
              maxlength="10"
              placeholder="K7Q2M"
              autocomplete="off"
              class="tg-field flex-1 min-w-0 text-[26px] sm:text-[28px] font-extrabold tracking-[0.3em] uppercase text-center p-3"
              @input="onCodeInput"
              @keyup.enter="game.joinRoom()"
            />
            <button
              type="button"
              class="btn-ink rounded-2xl px-5 sm:px-[22px] font-bold text-[17px] cursor-pointer"
              @click="game.joinRoom()"
            >
              Rejoindre
            </button>
          </div>
        </div>

        <p v-if="roomErrorText" role="alert" class="m-0 px-4 py-3 rounded-2xl bg-[#FFE3EA] text-[#7A1E36] text-[15px] font-semibold">
          {{ roomErrorText }}
        </p>

        <div class="flex items-center gap-3 text-[13px] font-bold text-[var(--tg-paper-muted)]" aria-hidden="true">
          <span class="flex-1 h-0.5 bg-[var(--tg-paper-line)]" />ou<span class="flex-1 h-0.5 bg-[var(--tg-paper-line)]" />
        </div>

        <button
          type="button"
          class="btn-primary flex justify-center items-center gap-2.5 p-[18px] text-xl cursor-pointer"
          @click="showCreateModal = true"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          Créer une partie
        </button>
      </div>
    </section>

    <section id="salons" class="flex flex-col gap-5 scroll-mt-6">
      <div class="flex items-baseline justify-between flex-wrap gap-2">
        <h2 class="m-0 text-[28px] sm:text-[32px]">Salons ouverts</h2>
        <p class="m-0 text-[15px] text-[var(--tg-muted)]">Mis à jour en direct</p>
      </div>
      <p
        v-if="game.activeRooms.length === 0"
        class="m-0 py-12 text-center text-[var(--tg-muted)] border-2 border-dashed border-[var(--tg-line)] rounded-[22px]"
      >
        Aucun salon en attente pour l'instant. Crée le premier !
      </p>
      <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
        <button
          v-for="room in game.activeRooms"
          :key="room.id"
          type="button"
          class="tg-lift flex flex-col gap-[18px] p-[22px] text-left border-2 border-[var(--tg-line)] hover:border-[var(--tg-blue)] rounded-[22px] bg-[var(--tg-surface)] cursor-pointer"
          @click="game.joinRoom(room.code)"
        >
          <span class="flex justify-between items-center w-full gap-3">
            <span class="tg-chip-code">{{ room.code }}</span>
            <span class="text-sm text-[var(--tg-muted)]">{{ room.settings.maxRounds }} manches · {{ room.settings.roundDuration }} s</span>
          </span>
          <span class="text-2xl font-bold tracking-[-0.02em] truncate w-full">{{ room.name }}</span>
          <span class="flex justify-between items-center w-full">
            <span class="flex" aria-hidden="true">
              <span
                v-for="(c, i) in roomDots(room)"
                :key="i"
                class="w-[34px] h-[34px] -mr-2 rounded-full border-[3px] border-[var(--tg-surface)]"
                :style="{ background: c }"
              />
            </span>
            <span class="text-[15px] font-bold">{{ room.playerCount }} / {{ room.maxPlayers }} joueurs</span>
          </span>
        </button>
      </div>
    </section>

    <!-- Explication de l'application : requise pour la validation Google OAuth. -->
    <section id="comment" class="flex flex-col gap-5 scroll-mt-6">
      <div class="flex flex-col gap-2 max-w-3xl">
        <h2 class="m-0 text-[28px] sm:text-[32px]">Qu'est-ce que TuneGuess ?</h2>
        <p class="m-0 text-[var(--tg-text-soft)] leading-relaxed">
          TuneGuess est un jeu de blind test musical en temps réel, open source et auto-hébergé. Créez un salon, invitez vos amis,
          et devinez à qui appartient chaque morceau qui passe pour accumuler des points.
        </p>
      </div>
      <div class="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-4">
        <div class="p-7 rounded-[22px] bg-[var(--tg-surface)] flex flex-col gap-3">
          <span class="text-5xl font-extrabold leading-none text-[var(--tg-blue)]">1</span>
          <h3 class="m-0 text-[22px]">Créez un salon</h3>
          <p class="m-0 text-[var(--tg-text-soft)] leading-relaxed">Partagez le code ou le lien d'invitation. Jusqu'à 10 joueurs.</p>
        </div>
        <div class="p-7 rounded-[22px] bg-[var(--tg-surface)] flex flex-col gap-3">
          <span class="text-5xl font-extrabold leading-none text-[var(--tg-lilac)]">2</span>
          <h3 class="m-0 text-[22px]">Connectez votre musique</h3>
          <p class="m-0 text-[var(--tg-text-soft)] leading-relaxed">
            YouTube Music, ListenBrainz, Jellyfin, Spotify ou Last.fm. Vos jetons de connexion et votre historique ne servent qu'à la partie et ne sont jamais stockés durablement.
          </p>
        </div>
        <div class="p-7 rounded-[22px] bg-[var(--tg-surface)] flex flex-col gap-3">
          <span class="text-5xl font-extrabold leading-none text-[var(--tg-teal)]">3</span>
          <h3 class="m-0 text-[22px]">Devinez vite</h3>
          <p class="m-0 text-[var(--tg-text-soft)] leading-relaxed">Plus vous répondez tôt, plus vous marquez : de 1000 à 100 points par manche.</p>
        </div>
      </div>
    </section>

    <CreateRoomModal :open="showCreateModal" @close="showCreateModal = false" @create="onCreate" />
  </div>
</template>
