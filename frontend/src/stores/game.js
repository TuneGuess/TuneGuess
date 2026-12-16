import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { socket } from '@/services/socket';
import { sanitizeInput, MAX_NAME_LENGTH } from '@/utils/sanitize';
import { API_BASE } from '@/config';
import { colorAt } from '@/utils/playerColors';

let listenersBound = false;
let oauthHandled = false;
// Fournisseur dont cet onglet attend le retour OAuth : les autres onglets ignorent le jeton.
let pendingOAuth = null;

// Place dans le salon (id du salon + jeton secret), par onglet : survit à un rechargement ou une coupure.
const SESSION_KEY = 'tuneguess_session';
function readSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}
function saveSession(data) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(data));
}
function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
}

export const useGameStore = defineStore('game', () => {
  const name = ref(localStorage.getItem('player_name') || '');
  const players = ref([]);
  const activeRooms = ref([]);

  const roomId = ref(null);
  const roomCode = ref('');
  const roomName = ref('');
  const isHost = ref(false);
  const myPlayerId = ref(null);
  const loadingRound = ref(false);
  const settings = ref({ maxRounds: 10, roundDuration: 30 });

  const joinCodeInput = ref('');
  const pendingInviteCode = ref(null);
  const roomError = ref('');
  const spotifyLinked = ref(false);
  const youtubeLinked = ref(false);
  const jellyfinLinked = ref(false);
  const lastfmLinked = ref(false);
  const lastfmUsername = ref(localStorage.getItem('lastfm_username') || '');
  const listenbrainzLinked = ref(false);
  const listenbrainzUsername = ref(localStorage.getItem('listenbrainz_username') || '');
  const listenbrainzConnecting = ref(false);
  const jellyfinServerUrl = ref(localStorage.getItem('jellyfin_server_url') || '');
  const jellyfinCode = ref(null);
  const jellyfinSecret = ref(null);
  const jellyfinConnecting = ref(false);
  let jellyfinPollInterval = null;
  const copySuccess = ref(false);

  const currentTrack = ref(null);
  const gamePlayers = ref([]);
  const answerResult = ref(null);
  const startTime = ref(null);
  const gameOver = ref(null);
  const roundState = ref(null);
  // Compte à rebours calé sur le temps restant envoyé par le serveur (pas sur l'horloge du client).
  const roundDeadline = ref(null);
  const roundDurationMs = ref(30000);
  // Choix envoyé pour la manche en cours ; sa justesse n'est affichée qu'en fin de manche.
  const myPick = ref(null);
  // Scores au début de la manche : affichés pendant la manche pour ne pas trahir les bonnes réponses.
  const roundStartScores = ref({});
  const roundTrack = ref(null);
  const roundInfo = ref({ round: 0, maxRounds: 0 });
  const fastestAnswer = ref(null);
  const spotifyProfileName = ref(localStorage.getItem('spotify_profile_name') || '');

  const inviteLink = computed(() =>
    roomCode.value
      ? `${window.location.origin}/room/${roomCode.value}`
      : ''
  );

  const canLaunch = computed(() => isHost.value && players.value.length >= 2);

  const sortedPlayers = computed(() =>
    [...players.value].sort((a, b) => b.score - a.score)
  );

  function setName(value) {
    name.value = value.slice(0, MAX_NAME_LENGTH);
  }

  function requireName() {
    const safe = sanitizeInput(name.value);
    if (!safe) {
      alert('Choisis un pseudo (max 20 caractères).');
      return null;
    }
    localStorage.setItem('player_name', safe);
    name.value = safe;
    return safe;
  }

  function refreshActiveRooms() {
    socket.emit('list_active_rooms');
  }

  async function fetchTracks(endpoint, token) {
    const res = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(data.error || "Impossible de récupérer les morceaux.");
      err.code = data.code;
      throw err;
    }
    const data = await res.json();
    if (!Array.isArray(data)) {
      throw new Error("Format de réponse de l'API invalide.");
    }
    return data;
  }

  // Le serveur n'accepte que ces champs ; il retrouve lui-même les extraits et ne garde que les images d'hôtes connus.
  function emitTracks(tracks, jellyfin) {
    const payload = tracks.map(({ id, provider, name, artists, albumName, imageUrl, deezerId }) => ({ id, provider, name, artists, albumName, imageUrl, deezerId }));
    socket.emit('store_tracks', { tracks: payload, jellyfin });
  }

  async function loadSpotifyTracks(spotifyToken) {
    roomError.value = '';
    try {
      // Récupérer le nom de profil Spotify (pour l'affichage dans la waiting)
      try {
        const meRes = await fetch('https://api.spotify.com/v1/me', {
          headers: { Authorization: `Bearer ${spotifyToken}` },
        });
        if (meRes.ok) {
          const me = await meRes.json();
          const display = me?.display_name || me?.id || '';
          if (display) {
            spotifyProfileName.value = display;
            localStorage.setItem('spotify_profile_name', display);
          }
        }
      } catch {
        // Non bloquant
      }

      const recentTracks = await fetchTracks(`${API_BASE}/api/tracks/recent?provider=spotify`, spotifyToken);
      const topTracks = await fetchTracks(`${API_BASE}/api/tracks/top?provider=spotify`, spotifyToken);

      const allTracks = [...recentTracks, ...topTracks];
      const seenIds = new Set();
      const uniqueTracks = [];
      for (const track of allTracks) {
        if (track?.id && !seenIds.has(track.id)) {
          seenIds.add(track.id);
          uniqueTracks.push(track);
        }
      }

      if (uniqueTracks.length === 0) {
        throw new Error("Aucun morceau trouvé dans votre bibliothèque Spotify.");
      }

      emitTracks(uniqueTracks);
      spotifyLinked.value = true;
    } catch (err) {
      console.error("Erreur Spotify tracks loading:", err);
      roomError.value = {
        message: err.message,
        code: err.code || 'API_ERROR',
        provider: 'spotify'
      };
      spotifyLinked.value = false;
    }
  }

  async function loadYouTubeTracks(youtubeToken) {
    roomError.value = '';
    try {
      // « top » et « recent » lisent la même bibliothèque côté YouTube : un seul appel suffit.
      const allTracks = await fetchTracks(`${API_BASE}/api/tracks/top?provider=youtube`, youtubeToken);
      const seenIds = new Set();
      const uniqueTracks = [];
      for (const track of allTracks) {
        if (track?.id && !seenIds.has(track.id)) {
          seenIds.add(track.id);
          uniqueTracks.push(track);
        }
      }

      if (uniqueTracks.length === 0) {
        throw new Error("Aucun morceau trouvé dans votre bibliothèque YouTube.");
      }

      emitTracks(uniqueTracks);
      youtubeLinked.value = true;
    } catch (err) {
      console.error("Erreur YouTube tracks loading:", err);
      roomError.value = {
        message: err.message,
        code: err.code || 'API_ERROR',
        provider: 'youtube'
      };
      youtubeLinked.value = false;
    }
  }

  async function loadLastfmTracks(username) {
    roomError.value = '';
    try {
      const recentTracks = await fetchTracks(`${API_BASE}/api/tracks/recent?provider=lastfm`, username);
      const topTracks = await fetchTracks(`${API_BASE}/api/tracks/top?provider=lastfm`, username);

      const allTracks = [...recentTracks, ...topTracks];
      const seenIds = new Set();
      const uniqueTracks = [];
      for (const track of allTracks) {
        if (track?.id && !seenIds.has(track.id)) {
          seenIds.add(track.id);
          uniqueTracks.push(track);
        }
      }

      if (uniqueTracks.length === 0) {
        throw new Error("Aucun morceau trouvé pour cet utilisateur Last.fm.");
      }

      emitTracks(uniqueTracks);
      lastfmLinked.value = true;
      lastfmUsername.value = username;
      localStorage.setItem('lastfm_username', username);
    } catch (err) {
      console.error("Erreur Last.fm tracks loading:", err);
      roomError.value = {
        message: err.message,
        code: err.code || 'API_ERROR',
        provider: 'lastfm'
      };
      lastfmLinked.value = false;
    }
  }

  function connectLastfm(username) {
    roomError.value = '';
    const safeUser = sanitizeInput((username || '').toString().trim());
    if (!safeUser) {
      alert('Veuillez saisir un nom d’utilisateur Last.fm.');
      return;
    }
    if (roomCode.value) {
      localStorage.setItem('active_room_code', roomCode.value);
    }
    loadLastfmTracks(safeUser);
  }

  async function loadListenBrainzTracks(username) {
    roomError.value = '';
    listenbrainzConnecting.value = true;
    try {
      const encodedUser = encodeURIComponent(username);
      const recentTracks = await fetchTracks(`${API_BASE}/api/tracks/recent?provider=listenbrainz`, encodedUser);
      const topTracks = await fetchTracks(`${API_BASE}/api/tracks/top?provider=listenbrainz`, encodedUser);

      const allTracks = [...recentTracks, ...topTracks];
      const seenIds = new Set();
      const uniqueTracks = [];
      for (const track of allTracks) {
        if (track?.id && !seenIds.has(track.id)) {
          seenIds.add(track.id);
          uniqueTracks.push(track);
        }
      }

      if (uniqueTracks.length === 0) {
        throw new Error("Aucun morceau trouvé pour cet utilisateur ListenBrainz.");
      }

      emitTracks(uniqueTracks);
      listenbrainzLinked.value = true;
      listenbrainzUsername.value = username;
      localStorage.setItem('listenbrainz_username', username);
    } catch (err) {
      console.error("Erreur ListenBrainz tracks loading:", err);
      roomError.value = {
        message: err.message,
        code: err.code || 'API_ERROR',
        provider: 'listenbrainz'
      };
      listenbrainzLinked.value = false;
    } finally {
      listenbrainzConnecting.value = false;
    }
  }

  function connectListenBrainz(username) {
    roomError.value = '';
    const safeUser = sanitizeInput((username || '').toString().trim(), 64);
    if (!safeUser) {
      alert("Veuillez saisir un nom d'utilisateur ListenBrainz.");
      return;
    }
    if (roomCode.value) {
      localStorage.setItem('active_room_code', roomCode.value);
    }
    loadListenBrainzTracks(safeUser);
  }

  function bindSocketListeners(router) {
    if (listenersBound) return;
    listenersBound = true;

    // Le jeton n'est traité qu'une fois, et seulement par l'onglet qui a ouvert la connexion.
    async function receiveOAuthToken(provider, token) {
      if (!token || provider !== pendingOAuth) return;
      pendingOAuth = null;
      if (provider === 'spotify') await loadSpotifyTracks(token);
      else if (provider === 'youtube') await loadYouTubeTracks(token);
    }

    window.addEventListener('message', async (event) => {
      if (event.origin !== window.location.origin) return;
      const match = /^(spotify|youtube)_token$/.exec(event.data?.type || '');
      if (match) await receiveOAuthToken(match[1], event.data.token);
    });

    window.addEventListener('storage', async (event) => {
      if (event.key === 'oauth_token_received' && event.newValue) {
        const [provider, token] = event.newValue.split('|');
        await receiveOAuthToken(provider, token);
      }
    });

    // Reprise de place après une coupure ou un rechargement de la page.
    function tryRejoin() {
      const session = readSession();
      if (session?.roomId && session?.sessionToken) socket.emit('rejoin_room', session);
    }
    socket.on('connect', tryRejoin);
    if (socket.connected) tryRejoin();

    socket.on('rejoin_failed', ({ message } = {}) => {
      clearSession();
      if (roomId.value) {
        resetRoomState();
        roomError.value = message || 'Votre place dans le salon a expiré.';
        router.push({ name: 'lobby' });
      }
    });

    // Exclusion par l'admin, salon supprimé ou fermé pour inactivité : retour au lobby avec le motif.
    const backToLobby = (fallback) => ({ message } = {}) => {
      clearSession();
      resetRoomState();
      roomError.value = message || fallback;
      router.push({ name: 'lobby' });
      refreshActiveRooms();
    };
    socket.on('kicked', backToLobby('Vous avez été exclu du salon.'));
    socket.on('room_closed', backToLobby('Le salon a été fermé.'));

    socket.on('active_rooms', (rooms) => {
      activeRooms.value = rooms;
    });

    socket.on('update_players', (serverPlayers) => {
      players.value = serverPlayers;
      const me = serverPlayers.find((p) => p.id === myPlayerId.value);
      if (me) isHost.value = !!me.isHost;
    });

    socket.on('room_joined', (data) => {
      // Reprise après coupure : le serveur a gardé les morceaux, les comptes restent liés.
      if (!data.rejoined) resetLinkedProviders();
      myPlayerId.value = data.playerId;
      saveSession({ roomId: data.roomId, sessionToken: data.sessionToken });
      gameOver.value = null;
      roomId.value = data.roomId;
      roomCode.value = data.code;
      roomName.value = data.name;
      settings.value = data.settings;
      isHost.value = data.isHost;
      roomError.value = '';
      localStorage.setItem('active_room_code', data.code);
      router.push({ name: 'waiting', params: { code: data.code } });
    });

    socket.on('room_settings', (s) => {
      settings.value = s;
    });

    // Refus du serveur à la connexion (limite par adresse) : socket.io ne retente pas, on l'affiche.
    socket.on('connect_error', (err) => {
      roomError.value = err?.message || 'Connexion au serveur impossible.';
    });

    socket.on('room_error', ({ message }) => {
      roomError.value = message || 'Erreur salon.';
      loadingRound.value = false;
    });

    socket.on('round_loading', () => {
      loadingRound.value = true;
    });

    socket.on('new_question', (data) => {
      loadingRound.value = false;
      if (data.round === 1) fastestAnswer.value = null;
      myPick.value = null;
      roundTrack.value = data.track;
      roundInfo.value = { round: data.round, maxRounds: data.maxRounds };
      roundStartScores.value = Object.fromEntries(players.value.map((p) => [p.id, p.score]));
      roundDurationMs.value = (settings.value.roundDuration || 30) * 1000;
      roundDeadline.value = Date.now() + roundDurationMs.value;
      currentTrack.value = data.track;
      gamePlayers.value = data.players;
      answerResult.value = null;
      startTime.value = Date.now();
      gameOver.value = null;
      roundState.value = null;
      router.push({ name: 'game' });
    });

    socket.on('answer_result', (result) => {
      answerResult.value = result;
    });

    socket.on('round_state', (state) => {
      roundState.value = state;
      if (typeof state?.remainingMs === 'number') roundDeadline.value = Date.now() + state.remainingMs;
      if (state?.durationMs) roundDurationMs.value = state.durationMs;
      // Réponse la plus rapide de la partie, pour l'écran de fin.
      for (const a of state?.answers || []) {
        if (a.correct && (!fastestAnswer.value || a.elapsedMs < fastestAnswer.value.elapsedMs)) {
          const who = players.value.find((p) => p.id === a.playerId);
          fastestAnswer.value = { name: who?.name || '?', elapsedMs: a.elapsedMs, track: roundTrack.value?.name || '' };
        }
      }
    });

    socket.on('no_tracks', () => {
      loadingRound.value = false;
      alert('Impossible de lancer : aucun morceau enregistré. Chaque joueur doit connecter un service de musique (Spotify, YouTube, Jellyfin, Last.fm ou ListenBrainz).');
    });

    socket.on('game_over', (data) => {
      loadingRound.value = false;
      gameOver.value = data.players;
      roundState.value = null;
      router.push({ name: 'waiting', params: { code: roomCode.value } });
    });

    socket.on('left_room', () => {
      clearSession();
      resetRoomState();
      router.push({ name: 'lobby' });
      refreshActiveRooms();
    });

    refreshActiveRooms();
    // La liste ne sert qu'au lobby : inutile de la redemander pendant une partie.
    setInterval(() => {
      if (!roomId.value) refreshActiveRooms();
    }, 8000);
  }

  function initFromRoute(router) {
    bindSocketListeners(router);
    // Reliquat d'une ancienne version qui laissait le jeton OAuth dans le localStorage.
    localStorage.removeItem('oauth_token_received');

    const params = new URLSearchParams(window.location.search);
    const inviteCode = params.get('room');
    if (inviteCode) {
      const code = inviteCode.toUpperCase();
      pendingInviteCode.value = code;
      joinCodeInput.value = code;
      router.replace({ name: 'lobby', query: { room: code } });
    }

    handleOAuthReturn();
  }

  function handleOAuthReturn() {
    // Le serveur renvoie le jeton dans le fragment (#), qui n'est jamais transmis au serveur.
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const token = hashParams.get('token');
    const provider = hashParams.get('provider') || 'spotify';
    if (!token || oauthHandled) return;
    oauthHandled = true;
    history.replaceState(null, '', window.location.pathname + window.location.search);

    // Un seul canal, pour que la fenêtre principale ne charge pas les morceaux deux fois :
    // postMessage vers l'opener, sinon (opener perdu) l'événement storage, le jeton étant retiré aussitôt.
    let delivered = false;
    if (window.opener) {
      try {
        window.opener.postMessage({ type: `${provider}_token`, token: token }, window.location.origin);
        delivered = true;
      } catch (err) {
        console.error("Échec postMessage:", err);
      }
    }
    if (!delivered) {
      localStorage.setItem('oauth_token_received', `${provider}|${token}`);
      localStorage.removeItem('oauth_token_received');
    }

    // 3. Fermeture de la fenêtre (puisque c'est forcément un flux OAuth de popup)
    // On remplace le contenu de la page par un message propre si elle ne se ferme pas tout de suite
    if (document && document.body) {
      document.body.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; background: #121214; color: #E4E4E7; font-family: sans-serif; text-align: center; padding: 20px;">
          <h1 style="color: #1DB954; font-size: 24px; margin-bottom: 10px;">Connexion réussie !</h1>
          <p style="color: #8A8585; font-size: 16px;">Cette fenêtre va se fermer automatiquement.</p>
          <p style="color: #555; font-size: 14px; margin-top: 20px;">Si elle ne se ferme pas, vous pouvez la fermer manuellement.</p>
        </div>
      `;
    }

    setTimeout(() => {
      window.close();
    }, 1000);
  }

  function createRoom(roomLabel) {
    const safeName = requireName();
    if (!safeName) return;
    socket.emit('create_room', {
      roomName: sanitizeInput(roomLabel),
      playerName: safeName,
    });
  }

  function joinRoom(code) {
    const safeName = requireName();
    if (!safeName) return;
    const roomCodeToUse = sanitizeInput(code || joinCodeInput.value, 10).toUpperCase();
    if (!roomCodeToUse) {
      roomError.value = 'Code salon invalide.';
      return;
    }
    socket.emit('join_room', { roomCode: roomCodeToUse, playerName: safeName });
  }

  function joinFromInvite() {
    if (pendingInviteCode.value) {
      joinRoom(pendingInviteCode.value);
    }
  }

  function spotifyLogin() {
    roomError.value = '';
    const safeName = requireName();
    if (!safeName) return;
    if (roomCode.value) {
      localStorage.setItem('active_room_code', roomCode.value);
    }
    pendingOAuth = 'spotify';
    const width = 600, height = 800;
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;
    window.open(
      `${API_BASE}/auth/spotify/login`,
      'SpotifyLogin',
      `width=${width},height=${height},top=${top},left=${left},scrollbars=yes,resizable=yes`
    );
  }

  function youtubeLogin() {
    roomError.value = '';
    const safeName = requireName();
    if (!safeName) return;
    if (roomCode.value) {
      localStorage.setItem('active_room_code', roomCode.value);
    }
    pendingOAuth = 'youtube';
    const width = 600, height = 800;
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;
    window.open(
      `${API_BASE}/auth/youtube/login`,
      'YouTubeLogin',
      `width=${width},height=${height},top=${top},left=${left},scrollbars=yes,resizable=yes`
    );
  }

  function updateSettings(partial) {
    if (!isHost.value) return;
    settings.value = { ...settings.value, ...partial };
    socket.emit('update_settings', settings.value);
  }

  async function copyInviteLink() {
    try {
      await navigator.clipboard.writeText(inviteLink.value);
      copySuccess.value = true;
      setTimeout(() => { copySuccess.value = false; }, 2000);
    } catch {
      alert('Copie impossible — copiez le lien manuellement.');
    }
  }

  function leaveRoom() {
    socket.emit('leave_room');
  }

  function startGame() {
    if (!canLaunch.value) return;
    socket.emit('start_game');
  }

  // Les points sont calculés par le serveur à partir de l'heure de réception.
  function submitGuess(playerId) {
    if (!startTime.value || myPick.value || roundState.value?.canProceed) return;
    myPick.value = playerId;
    socket.emit('answer', { playerId });
  }

  /** Couleur stable d'un joueur : son rang d'arrivée dans le salon. */
  function playerColor(playerId) {
    const i = players.value.findIndex((p) => p.id === playerId);
    return colorAt(i < 0 ? 0 : i);
  }

  function dismissGameOver() {
    gameOver.value = null;
  }

  function nextRound() {
    socket.emit('next_round');
  }

  async function initiateJellyfin(serverUrl) {
    roomError.value = '';
    const cleanUrl = serverUrl.trim().replace(/\/$/, '');
    if (!cleanUrl) {
      alert('Veuillez saisir une URL de serveur Jellyfin.');
      return;
    }
    localStorage.setItem('jellyfin_server_url', cleanUrl);
    jellyfinServerUrl.value = cleanUrl;
    jellyfinConnecting.value = true;
    jellyfinCode.value = null;
    jellyfinSecret.value = null;

    try {
      const res = await fetch(`${API_BASE}/auth/jellyfin/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverUrl: cleanUrl }),
      });
      if (!res.ok) throw new Error("Erreur d'initialisation");
      const data = await res.json();
      jellyfinCode.value = data.code;
      jellyfinSecret.value = data.secret;

      if (jellyfinPollInterval) clearInterval(jellyfinPollInterval);
      jellyfinPollInterval = setInterval(() => pollJellyfin(cleanUrl, data.secret), 3000);
    } catch (err) {
      console.error(err);
      alert("Impossible de contacter le serveur Jellyfin via le backend. Vérifiez l'URL.");
      jellyfinConnecting.value = false;
    }
  }

  async function pollJellyfin(serverUrl, secret) {
    try {
      const res = await fetch(`${API_BASE}/auth/jellyfin/authenticate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serverUrl, secret }),
      });
      if (!res.ok) return;
      const data = await res.json();
      
      if (data && data.token) {
        clearInterval(jellyfinPollInterval);
        jellyfinPollInterval = null;
        jellyfinCode.value = null;
        jellyfinSecret.value = null;
        jellyfinConnecting.value = false;

        await loadJellyfinTracks(data.token, serverUrl, data.userId);
      }
    } catch (err) {
      // Ignorer
    }
  }

  async function loadJellyfinTracks(token, serverUrl, userId) {
    roomError.value = '';
    try {
      const recentTracks = await fetchTracks(`${API_BASE}/api/tracks/recent?provider=jellyfin&serverUrl=${encodeURIComponent(serverUrl)}&userId=${encodeURIComponent(userId)}`, token);
      const topTracks = await fetchTracks(`${API_BASE}/api/tracks/top?provider=jellyfin&serverUrl=${encodeURIComponent(serverUrl)}&userId=${encodeURIComponent(userId)}`, token);

      const allTracks = [...recentTracks, ...topTracks];
      const seenIds = new Set();
      const uniqueTracks = [];
      for (const track of allTracks) {
        if (track?.id && !seenIds.has(track.id)) {
          seenIds.add(track.id);
          uniqueTracks.push(track);
        }
      }

      if (uniqueTracks.length === 0) {
        throw new Error("Aucun morceau trouvé sur votre serveur Jellyfin.");
      }

      emitTracks(uniqueTracks, { serverUrl, token });
      jellyfinLinked.value = true;
    } catch (err) {
      console.error("Erreur Jellyfin tracks loading:", err);
      roomError.value = {
        message: err.message,
        code: err.code || 'API_ERROR',
        provider: 'jellyfin'
      };
      jellyfinLinked.value = false;
    }
  }

  function clearRoomError() {
    roomError.value = '';
  }

  function cancelJellyfin() {
    if (jellyfinPollInterval) {
      clearInterval(jellyfinPollInterval);
      jellyfinPollInterval = null;
    }
    jellyfinCode.value = null;
    jellyfinSecret.value = null;
    jellyfinConnecting.value = false;
  }

  function resetRoomState() {
    resetLinkedProviders();
    gameOver.value = null;
    roomId.value = null;
    roomCode.value = '';
    roomName.value = '';
    players.value = [];
    isHost.value = false;
    myPlayerId.value = null;
    roundState.value = null;
    currentTrack.value = null;
    answerResult.value = null;
    loadingRound.value = false;
    localStorage.removeItem('active_room_code');
  }

  function resetLinkedProviders() {
    spotifyLinked.value = false;
    youtubeLinked.value = false;
    jellyfinLinked.value = false;
    lastfmLinked.value = false;
    listenbrainzLinked.value = false;
    listenbrainzConnecting.value = false;
    cancelJellyfin();
  }

  const linkedProvider = computed(() => {
    if (spotifyLinked.value) return 'spotify';
    if (youtubeLinked.value) return 'youtube';
    if (jellyfinLinked.value) return 'jellyfin';
    if (lastfmLinked.value) return 'lastfm';
    if (listenbrainzLinked.value) return 'listenbrainz';
    return null;
  });

  // Joueurs à qui appartenait le morceau : révélés à tous en même temps, à la fin de la manche.
  const revealedPlayerIds = computed(() => roundState.value?.correctPlayerIds || null);

  const canHostProceed = computed(() => {
    if (!isHost.value) return false;
    if (!roundState.value) return false;
    return !!roundState.value.canProceed;
  });

  return {
    name,
    players,
    activeRooms,
    roomId,
    roomCode,
    roomName,
    isHost,
    settings,
    joinCodeInput,
    pendingInviteCode,
    roomError,
    spotifyLinked,
    copySuccess,
    currentTrack,
    gamePlayers,
    answerResult,
    startTime,
    gameOver,
    roundState,
    spotifyProfileName,
    inviteLink,
    canLaunch,
    sortedPlayers,
    canHostProceed,
    revealedPlayerIds,
    myPlayerId,
    loadingRound,
    roundDeadline,
    roundDurationMs,
    myPick,
    roundStartScores,
    fastestAnswer,
    roundInfo,
    playerColor,
    dismissGameOver,
    MAX_NAME_LENGTH,
    setName,
    requireName,
    initFromRoute,
    createRoom,
    joinRoom,
    joinFromInvite,
    spotifyLogin,
    updateSettings,
    copyInviteLink,
    leaveRoom,
    startGame,
    submitGuess,
    nextRound,
    jellyfinLinked,
    lastfmLinked,
    lastfmUsername,
    listenbrainzLinked,
    listenbrainzUsername,
    listenbrainzConnecting,
    jellyfinServerUrl,
    jellyfinCode,
    jellyfinConnecting,
    initiateJellyfin,
    cancelJellyfin,
    youtubeLinked,
    youtubeLogin,
    linkedProvider,
    connectLastfm,
    connectListenBrainz,
    clearRoomError,
  };
});
