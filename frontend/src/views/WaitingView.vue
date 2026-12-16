<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useGameStore } from '@/stores/game';
import GameOverPodium from '@/components/GameOverPodium.vue';
import { initialOf } from '@/utils/playerColors';

const props = defineProps({
  code: { type: String, default: '' },
});

const router = useRouter();
const game = useGameStore();

// Spotify et Last.fm restent désactivés pour l'instant : on oriente vers ListenBrainz.
const SERVICES = [
  { id: 'youtube', name: 'YouTube Music', hint: "Playlists et J'aime" },
  { id: 'listenbrainz', name: 'ListenBrainz', hint: 'Par pseudo' },
  { id: 'jellyfin', name: 'Jellyfin', hint: 'Ton serveur' },
  { id: 'spotify', name: 'Spotify', hint: 'Indisponible', disabled: true },
  { id: 'lastfm', name: 'Last.fm', hint: 'Indisponible', disabled: true },
];
const PROVIDER_NAMES = { spotify: 'Spotify', youtube: 'YouTube Music', jellyfin: 'Jellyfin', lastfm: 'Last.fm', listenbrainz: 'ListenBrainz' };
const ROUND_OPTIONS = [5, 10, 15, 20];
const DURATION_OPTIONS = [15, 30, 45, 60];

const activeProviderTab = ref('youtube');
const jellyfinUrlInput = ref(game.jellyfinServerUrl || '');
const listenbrainzUsernameInput = ref(game.listenbrainzUsername || '');
const jellyfinInputRef = ref(null);
const listenbrainzInputRef = ref(null);

const readyCount = computed(() => game.players.filter((p) => p.platformConnected).length);
const host = computed(() => game.players.find((p) => p.isHost));
const missingMusic = computed(() => game.players.filter((p) => !p.platformConnected).map((p) => p.name));
const estimatedMinutes = computed(() =>
  Math.ceil((game.settings.maxRounds * (game.settings.roundDuration + 10)) / 60)
);

const linkedLabel = computed(() => {
  const p = game.linkedProvider;
  if (!p) return '';
  if (p === 'spotify' && game.spotifyProfileName) return `Spotify connecté (${game.spotifyProfileName})`;
  if (p === 'lastfm') return `Last.fm connecté (${game.lastfmUsername})`;
  if (p === 'listenbrainz') return `ListenBrainz connecté (${game.listenbrainzUsername})`;
  return `${PROVIDER_NAMES[p]} connecté`;
});

const errorText = computed(() =>
  typeof game.roomError === 'object' ? game.roomError?.message : game.roomError
);

const ERROR_DETAILS = {
  SPOTIFY_WHITELIST_ERROR: ["Compte non autorisé (mode développement) :", "TuneGuess utilise l'API Spotify en mode développement restreint. L'administrateur doit ajouter l'e-mail de votre compte Spotify dans son tableau de bord. Vous pouvez aussi passer par Jellyfin ou ListenBrainz."],
  SPOTIFY_UNAUTHORIZED: ['Session expirée :', "Votre connexion Spotify n'est plus valide. Reconnectez-vous."],
  JELLYFIN_UNAUTHORIZED: ['Connexion rejetée :', "L'authentification a échoué sur Jellyfin. Relancez la connexion."],
  JELLYFIN_CONNECTION_ERROR: ['Serveur injoignable :', "Impossible de joindre le serveur Jellyfin. Vérifiez l'URL et qu'il est accessible depuis Internet."],
  LASTFM_ERROR: ['Utilisateur introuvable :', 'Impossible de charger ce pseudo Last.fm. Vérifiez l’orthographe.'],
  LISTENBRAINZ_NOT_FOUND: ['Utilisateur introuvable :', "Impossible de charger ce nom d'utilisateur ListenBrainz. Vérifiez l’orthographe."],
  YOUTUBE_UNAUTHORIZED: ['Connexion Google expirée :', 'Votre connexion Google/YouTube a expiré ou a été révoquée. Reconnectez-vous.'],
};
const errorDetail = computed(() => {
  if (typeof game.roomError !== 'object' || !game.roomError) return null;
  return ERROR_DETAILS[game.roomError.code] || ['', 'Une erreur est survenue avec le service de musique.'];
});

function serviceState(s) {
  const linked = game.linkedProvider === s.id;
  const selected = !game.linkedProvider && activeProviderTab.value === s.id;
  return {
    linked,
    hint: linked ? 'Connecté' : s.hint,
    classes: linked
      ? 'border-[var(--tg-success)] bg-[#25381F] text-[#D6F2CC]'
      : selected
        ? 'border-[var(--tg-blue)] bg-[var(--tg-bg)] text-[var(--tg-text)]'
        : 'border-[var(--tg-line)] bg-[var(--tg-bg)] text-[var(--tg-text)]',
  };
}

watch(activeProviderTab, async (tab) => {
  await nextTick();
  const el = { jellyfin: jellyfinInputRef.value, listenbrainz: listenbrainzInputRef.value }[tab];
  if (el && !el.disabled) {
    el.focus();
    el.select();
  }
});

onMounted(() => {
  if (!game.roomCode && props.code) {
    router.replace({ name: 'lobby', query: { room: props.code } });
  }
});
</script>

<template>
  <div v-if="game.roomCode" class="w-full">
    <GameOverPodium v-if="game.gameOver" />

    <div v-else class="w-full max-w-[1200px] mx-auto px-5 sm:px-8 pt-2 pb-16 flex flex-wrap gap-8 items-start">
      <div class="flex-[999_1_600px] min-w-0 flex flex-col gap-7">
        <div class="flex flex-wrap gap-5 items-end justify-between">
          <div class="flex flex-col gap-1.5 min-w-0">
            <p class="m-0 text-[15px] font-bold text-[var(--tg-muted)]">Salle d'attente</p>
            <h1 class="m-0 text-[36px] sm:text-[46px] leading-none tracking-[-0.04em] break-words">{{ game.roomName }}</h1>
          </div>
          <div class="flex items-center gap-3 py-2.5 pr-2.5 pl-5 rounded-[20px] bg-[var(--tg-paper)] text-[var(--tg-ink)]">
            <div class="flex flex-col">
              <span class="text-xs font-bold text-[var(--tg-paper-muted)]">Code</span>
              <span class="text-[30px] font-extrabold tracking-[0.22em] leading-tight">{{ game.roomCode }}</span>
            </div>
            <button
              type="button"
              class="btn-ink flex items-center gap-2 px-[18px] py-3.5 rounded-[14px] font-bold text-[15px] cursor-pointer"
              @click="game.copyInviteLink()"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>
              {{ game.copySuccess ? 'Lien copié' : 'Copier le lien' }}
            </button>
          </div>
        </div>

        <section class="p-5 sm:p-6 rounded-3xl bg-[var(--tg-surface)] flex flex-col gap-[18px]" aria-labelledby="music-title">
          <div class="flex justify-between items-baseline flex-wrap gap-2">
            <h2 id="music-title" class="m-0 text-[22px]">Ta musique</h2>
            <p v-if="game.linkedProvider" class="m-0 text-[15px] font-bold text-[var(--tg-success)]">{{ linkedLabel }}</p>
            <p v-else class="m-0 text-[15px] text-[var(--tg-muted)]">Choisis un service</p>
          </div>

          <div class="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2.5">
            <button
              v-for="s in SERVICES"
              :key="s.id"
              type="button"
              :disabled="!!game.linkedProvider"
              :aria-pressed="activeProviderTab === s.id"
              class="flex flex-col items-start gap-1 px-4 py-3.5 rounded-2xl text-left border-2 cursor-pointer disabled:cursor-default transition-colors"
              :class="[serviceState(s).classes, s.disabled && !serviceState(s).linked ? 'opacity-50' : '']"
              @click="activeProviderTab = s.id"
            >
              <span class="text-base font-extrabold">{{ s.name }}</span>
              <span class="text-[13px] font-semibold opacity-80">{{ serviceState(s).hint }}</span>
            </button>
          </div>

          <div v-if="!game.linkedProvider" class="flex flex-col gap-3">
            <template v-if="activeProviderTab === 'youtube'">
              <button type="button" class="btn-primary self-start px-7 py-3.5 cursor-pointer" @click="game.youtubeLogin()">
                Connecter YouTube
              </button>
              <p class="m-0 text-sm text-[var(--tg-muted)]">Une fenêtre Google s'ouvre ; on lit tes playlists et tes vidéos « J'aime » de la catégorie Musique.</p>
            </template>

            <template v-else-if="activeProviderTab === 'listenbrainz'">
              <form class="flex gap-2.5 max-w-xl" @submit.prevent="game.connectListenBrainz(listenbrainzUsernameInput)">
                <label for="lb-user" class="sr-only">Nom d'utilisateur ListenBrainz</label>
                <input
                  id="lb-user"
                  ref="listenbrainzInputRef"
                  v-model="listenbrainzUsernameInput"
                  type="text"
                  maxlength="64"
                  placeholder="Nom d'utilisateur ListenBrainz"
                  :disabled="game.listenbrainzConnecting"
                  class="tg-input-dark flex-1 min-w-0 px-4 py-3 font-semibold disabled:opacity-50"
                />
                <button type="submit" :disabled="game.listenbrainzConnecting" class="btn-primary px-6 py-3 shrink-0 cursor-pointer">
                  {{ game.listenbrainzConnecting ? 'Chargement…' : 'Associer' }}
                </button>
              </form>
            </template>

            <template v-else-if="activeProviderTab === 'jellyfin'">
              <form
                v-if="!game.jellyfinCode && !game.jellyfinConnecting"
                class="flex gap-2.5 max-w-xl"
                @submit.prevent="game.initiateJellyfin(jellyfinUrlInput)"
              >
                <label for="jf-url" class="sr-only">URL du serveur Jellyfin</label>
                <input
                  id="jf-url"
                  ref="jellyfinInputRef"
                  v-model="jellyfinUrlInput"
                  type="url"
                  placeholder="https://jellyfin.exemple.fr"
                  class="tg-input-dark flex-1 min-w-0 px-4 py-3"
                />
                <button type="submit" class="btn-primary px-6 py-3 shrink-0 cursor-pointer">Associer</button>
              </form>
              <div v-else-if="game.jellyfinCode" class="flex flex-wrap items-center gap-4 p-4 rounded-2xl border-2 border-[var(--tg-line)] max-w-xl">
                <div class="flex flex-col gap-1">
                  <p class="m-0 text-sm text-[var(--tg-text-soft)]">Saisis ce code dans Jellyfin (Quick Connect) :</p>
                  <span class="text-[32px] font-extrabold tracking-[0.2em] text-[var(--tg-blue)]">{{ game.jellyfinCode }}</span>
                  <p class="m-0 text-sm text-[var(--tg-muted)]" aria-live="polite">En attente de validation…</p>
                </div>
                <button type="button" class="btn-secondary ml-auto px-5 py-2.5 text-sm font-bold cursor-pointer" @click="game.cancelJellyfin()">Annuler</button>
              </div>
              <p v-else class="m-0 text-sm text-[var(--tg-muted)]" aria-live="polite">Connexion au serveur…</p>
            </template>

            <p v-else class="m-0 text-sm text-[var(--tg-text-soft)]">
              {{ activeProviderTab === 'spotify' ? 'Spotify' : 'Last.fm' }} est désactivé pour le moment. Passe par
              <button type="button" class="font-bold text-[var(--tg-blue-light)] hover:underline cursor-pointer" @click="activeProviderTab = 'listenbrainz'">ListenBrainz</button>
              pour associer tes écoutes.
            </p>
          </div>

          <div v-if="errorText" role="alert" class="flex items-start gap-3 p-4 rounded-2xl bg-[#FFE3EA] text-[#7A1E36]">
            <div class="flex-1 min-w-0 flex flex-col gap-1">
              <p class="m-0 font-bold">{{ errorText }}</p>
              <p v-if="errorDetail" class="m-0 text-sm leading-relaxed">
                <strong v-if="errorDetail[0]">{{ errorDetail[0] }}</strong> {{ errorDetail[1] }}
              </p>
            </div>
            <button type="button" aria-label="Masquer l'erreur" class="p-1 rounded-lg cursor-pointer hover:bg-black/10" @click="game.clearRoomError()">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        </section>

        <section class="flex flex-col gap-4" aria-labelledby="players-title">
          <div class="flex justify-between items-baseline">
            <h2 id="players-title" class="m-0 text-[22px]">Joueurs</h2>
            <p class="m-0 text-[15px] text-[var(--tg-muted)]">{{ game.players.length }} / 10 · {{ readyCount }} prêt{{ readyCount > 1 ? 's' : '' }}</p>
          </div>
          <ul class="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-3 list-none p-0 m-0">
            <li
              v-for="p in game.players"
              :key="p.id"
              class="flex items-center gap-3 p-3.5 rounded-[18px] bg-[var(--tg-surface)] border-2"
              :class="p.id === game.myPlayerId ? 'border-[var(--tg-blue)]' : 'border-[var(--tg-line)]'"
            >
              <span class="tg-avatar w-11 h-11 text-lg" :style="{ background: game.playerColor(p.id) }" aria-hidden="true">{{ initialOf(p.name) }}</span>
              <div class="flex flex-col gap-0.5 min-w-0">
                <span class="flex items-center gap-1.5 min-w-0">
                  <span class="text-[17px] font-extrabold truncate">{{ p.name }}<template v-if="p.id === game.myPlayerId"> (toi)</template></span>
                  <svg v-if="p.isHost" width="16" height="16" viewBox="0 0 24 24" fill="var(--tg-yellow)" role="img" aria-label="Hôte" class="shrink-0"><path d="M3 18h18l-1.5-10-4.5 4-3-6-3 6-4.5-4z" /></svg>
                </span>
                <span v-if="p.connected === false" class="text-[13px] font-semibold text-[var(--tg-muted)]">Reconnexion…</span>
                <span v-else-if="p.platformConnected" class="text-[13px] font-semibold text-[var(--tg-success)]">Musique prête</span>
                <span v-else class="text-[13px] font-semibold text-[var(--tg-error)]">Pas de musique</span>
              </div>
            </li>
          </ul>
        </section>
      </div>

      <aside class="flex-[1_1_320px] min-w-0 tg-paper tg-paper-shadow p-6 sm:p-7 flex flex-col gap-6" aria-labelledby="settings-title">
        <div class="flex justify-between items-center gap-3">
          <h2 id="settings-title" class="m-0 text-[22px]">Réglages</h2>
          <span class="text-[13px] font-bold px-2.5 py-1.5 rounded-lg bg-[var(--tg-paper-2)] truncate">
            Hôte : {{ game.isHost ? 'toi' : host?.name }}
          </span>
        </div>

        <fieldset class="flex flex-col gap-2.5 border-0 p-0 m-0" :disabled="!game.isHost">
          <legend class="text-sm font-bold mb-2.5 p-0">Manches</legend>
          <div class="grid grid-cols-4 gap-1.5 p-1.5 rounded-2xl bg-[var(--tg-paper-2)]">
            <button
              v-for="n in ROUND_OPTIONS"
              :key="n"
              type="button"
              :aria-pressed="game.settings.maxRounds === n"
              class="py-3 rounded-xl text-lg font-extrabold cursor-pointer disabled:cursor-default"
              :class="game.settings.maxRounds === n ? 'bg-[var(--tg-ink)] text-[var(--tg-paper)]' : 'bg-transparent text-[var(--tg-ink)]'"
              @click="game.updateSettings({ maxRounds: n })"
            >{{ n }}</button>
          </div>
        </fieldset>

        <fieldset class="flex flex-col gap-2.5 border-0 p-0 m-0" :disabled="!game.isHost">
          <legend class="text-sm font-bold mb-2.5 p-0">Temps pour répondre</legend>
          <div class="grid grid-cols-4 gap-1.5 p-1.5 rounded-2xl bg-[var(--tg-paper-2)]">
            <button
              v-for="d in DURATION_OPTIONS"
              :key="d"
              type="button"
              :aria-pressed="game.settings.roundDuration === d"
              class="py-3 rounded-xl text-lg font-extrabold cursor-pointer disabled:cursor-default"
              :class="game.settings.roundDuration === d ? 'bg-[var(--tg-ink)] text-[var(--tg-paper)]' : 'bg-transparent text-[var(--tg-ink)]'"
              @click="game.updateSettings({ roundDuration: d })"
            >{{ d }} s</button>
          </div>
        </fieldset>

        <p v-if="missingMusic.length" class="m-0 px-4 py-3.5 rounded-[14px] bg-[#FFE3EA] text-[#7A1E36] text-[15px] leading-snug font-semibold">
          {{ missingMusic.join(', ') }} {{ missingMusic.length > 1 ? "n'ont" : "n'a" }} pas encore connecté de musique.
          La partie peut partir sans {{ missingMusic.length > 1 ? 'leurs' : 'ses' }} morceaux.
        </p>

        <template v-if="game.isHost">
          <button
            type="button"
            :disabled="!game.canLaunch || game.loadingRound"
            class="btn-primary flex justify-center items-center gap-2.5 p-5 text-[21px] cursor-pointer"
            :title="!game.canLaunch ? 'Il faut au moins 2 joueurs' : ''"
            @click="game.startGame()"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
            {{ game.loadingRound ? 'Chargement du morceau…' : 'Lancer la partie' }}
          </button>
          <p class="mt-[-12px] mb-0 text-center text-[13px] text-[var(--tg-paper-muted)]">
            <template v-if="!game.canLaunch">Il faut au moins 2 joueurs.</template>
            <template v-else>{{ game.settings.maxRounds }} manches de {{ game.settings.roundDuration }} s · environ {{ estimatedMinutes }} min</template>
          </p>
        </template>
        <p v-else class="m-0 p-5 rounded-full text-center font-bold bg-[var(--tg-paper-2)]" aria-live="polite">
          {{ game.loadingRound ? 'Chargement du morceau…' : `En attente de ${host?.name || "l'hôte"}…` }}
        </p>
      </aside>
    </div>
  </div>
</template>
