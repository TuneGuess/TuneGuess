import { randomBytes, randomUUID } from 'crypto';
import { Player } from './Player';
import { findDeezerTrack, getDeezerTrackById, MAX_ROOM_PLAYERS, safeImageUrl, trackKey } from './utils';
import { GenericTrack } from './MusicProvider';
import { normalizeServerUrl } from './outbound';

export interface RoomSettings {
  maxRounds: number;
  roundDuration: number;
}

/** Ce que le serveur garde d'un morceau envoyé par un client : seule URL, une image d'un hôte autorisé. */
export type StoredTrack = Pick<GenericTrack, 'id' | 'provider' | 'name' | 'artists' | 'albumName' | 'imageUrl' | 'deezerId'>;
export interface JellyfinSource { serverUrl: string; token: string }

export const MAX_STORED_TRACKS = 200;
/** Points d'une bonne réponse : de MAX_POINTS (réponse immédiate) à MIN_POINTS (dernière seconde). */
export const MAX_POINTS = 1000;
export const MIN_POINTS = 100;
const PROVIDERS: GenericTrack['provider'][] = ['lastfm', 'listenbrainz', 'spotify', 'deezer', 'apple-music', 'jellyfin', 'youtube'];
const MAX_TEXT = 300;

/** Valide le contenu de `store_tracks` ; null si quoi que ce soit ne respecte pas le schéma. */
export function parseTrackPayload(payload: unknown): { tracks: StoredTrack[]; jellyfin?: JellyfinSource } | null {
  const { tracks, jellyfin } = (payload ?? {}) as { tracks?: unknown; jellyfin?: unknown };
  if (!Array.isArray(tracks) || tracks.length === 0 || tracks.length > MAX_STORED_TRACKS) return null;

  const stored: StoredTrack[] = [];
  for (const t of tracks) {
    if (!t || typeof t !== 'object') return null;
    const { id, provider, name, artists, albumName, imageUrl, deezerId } = t as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)) return null;
    if (!PROVIDERS.includes(provider as GenericTrack['provider'])) return null;
    if (typeof name !== 'string' || typeof artists !== 'string') return null;
    if (albumName !== undefined && typeof albumName !== 'string') return null;
    if (deezerId !== undefined && (typeof deezerId !== 'string' || !/^\d{1,20}$/.test(deezerId))) return null;
    stored.push({
      id,
      provider: provider as GenericTrack['provider'],
      name: name.slice(0, MAX_TEXT),
      artists: artists.slice(0, MAX_TEXT),
      albumName: albumName?.slice(0, MAX_TEXT),
      imageUrl: safeImageUrl(imageUrl), // hôte non autorisé : image ignorée, morceau gardé
      deezerId,
    });
  }

  if (jellyfin === undefined) return { tracks: stored };
  const { serverUrl, token } = (jellyfin ?? {}) as { serverUrl?: unknown; token?: unknown };
  if (typeof token !== 'string' || !/^[\w-]{1,128}$/.test(token)) return null;
  try {
    return { tracks: stored, jellyfin: { serverUrl: normalizeServerUrl(serverUrl), token } };
  } catch {
    return null;
  }
}

export class Room {
  public players: Player[] = [];
  public playerTracks: Record<string, StoredTrack[]> = {};
  public jellyfinSources: Record<string, JellyfinSource> = {};
  public selectionCounts: Record<string, number> = {};
  // mediaKey : identifiant opaque de l'extrait Jellyfin de la manche, seul moyen d'atteindre le proxy.
  // ownerIds : tous les joueurs qui ont ce morceau (playerId compris) ; désigner l'un d'eux est juste.
  public currentQuestion: { track: StoredTrack; playerId: string; ownerIds: string[]; mediaKey: string | null } | null = null;
  /** Question telle qu'envoyée aux joueurs, renvoyée à qui se reconnecte en cours de manche. */
  public currentQuestionData: unknown = null;
  /** Réponse de chaque joueur pour la manche en cours (renvoyée s'il se reconnecte, révélée à tous en fin de manche). */
  public answers = new Map<string, {
    correct: boolean; correctPlayerId: string; correctPlayerIds: string[];
    answerPlayerId: string; points: number; elapsedMs: number;
  }>();
  public answeredPlayers = new Set<string>();
  public roundStartedAtMs: number | null = null;
  public roundEndsAtMs: number | null = null;
  public status: 'waiting' | 'playing' = 'waiting';
  public settings: RoomSettings = { maxRounds: 10, roundDuration: 30 };
  public currentRound = 0;
  public playedTrackIds = new Set<string>();
  public roundTimeout: NodeJS.Timeout | null = null;
  public advancing = false;
  public inactivityTimeout: NodeJS.Timeout | null = null;
  /** Jeton secret de chaque joueur (jamais diffusé) : seul moyen de reprendre sa place après une coupure. */
  public sessionTokens: Record<string, string> = {};
  /** Socket qui porte chaque joueur ; change à chaque reconnexion. */
  public socketIds: Record<string, string> = {};
  public disconnectTimers: Record<string, NodeJS.Timeout> = {};

  constructor(
    public readonly id: string,
    public name: string,
    public creatorId: string
  ) {}

  public get code(): string {
    return this.id.startsWith('room-') ? this.id.slice(5).toUpperCase() : this.id.toUpperCase();
  }

  public getPublicSummary() {
    return {
      id: this.id,
      code: this.code,
      name: this.name,
      playerCount: this.players.length,
      maxPlayers: MAX_ROOM_PLAYERS,
      settings: this.settings,
    };
  }

  /** Ajoute le joueur et renvoie son jeton de session. */
  public addPlayer(player: Player, socketId: string = player.id): string {
    if (this.players.length >= MAX_ROOM_PLAYERS) {
      throw new Error('Le salon est complet.');
    }
    if (this.players.some((p) => p.id === player.id) || Object.values(this.socketIds).includes(socketId)) {
      throw new Error('Vous êtes déjà dans ce salon.');
    }
    this.players.push(player);
    this.socketIds[player.id] = socketId;
    const token = randomBytes(24).toString('hex');
    this.sessionTokens[player.id] = token;
    return token;
  }

  /** Joueur dont le jeton correspond, ou null. */
  public findPlayerBySession(token: unknown): Player | null {
    if (typeof token !== 'string' || !token) return null;
    const entry = Object.entries(this.sessionTokens).find(([, t]) => t === token);
    return entry ? this.players.find((p) => p.id === entry[0]) || null : null;
  }

  public publicPlayers() {
    return this.players.map((p) => p.toPublic());
  }

  public clearDisconnectTimer(playerId: string): void {
    clearTimeout(this.disconnectTimers[playerId]);
    delete this.disconnectTimers[playerId];
  }

  public clearAllDisconnectTimers(): void {
    for (const id of Object.keys(this.disconnectTimers)) this.clearDisconnectTimer(id);
  }

  public removePlayer(playerId: string): void {
    this.players = this.players.filter((p) => p.id !== playerId);
    delete this.playerTracks[playerId];
    delete this.jellyfinSources[playerId];
    delete this.selectionCounts[playerId];
    delete this.sessionTokens[playerId];
    delete this.socketIds[playerId];
    this.clearDisconnectTimer(playerId);

    if (this.creatorId === playerId) {
      this.assignHostIfNeeded();
      if (this.players.length > 0) {
        this.creatorId = this.players.find((p) => p.isHost)?.id || this.players[0].id;
      }
    }
  }

  public assignHostIfNeeded(): void {
    if (this.players.length === 0) return;
    const hasHost = this.players.some((p) => p.isHost);
    if (!hasHost) {
      this.players[0].isHost = true;
      this.creatorId = this.players[0].id;
    }
  }

  public storeTracks(playerId: string, tracks: StoredTrack[], jellyfin?: JellyfinSource): void {
    this.playerTracks[playerId] = tracks;
    if (jellyfin) this.jellyfinSources[playerId] = jellyfin;
    else delete this.jellyfinSources[playerId];
    if (!this.selectionCounts[playerId]) this.selectionCounts[playerId] = 0;
    const player = this.players.find((p) => p.id === playerId);
    if (player) player.platformConnected = tracks.length > 0;
  }

  public async selectNextQuestion() {
    const playerToTracks: Record<string, StoredTrack[]> = {};
    for (const [playerId, tracks] of Object.entries(this.playerTracks)) {
      // Clé indépendante du service : un titre déjà joué ne revient pas via un autre joueur.
      const unplayed = (tracks || []).filter((track) => track && !this.playedTrackIds.has(trackKey(track.name, track.artists)));
      if (unplayed.length > 0) {
        playerToTracks[playerId] = unplayed;
      }
    }

    const playerIdsWithTracks = Object.keys(playerToTracks);
    if (playerIdsWithTracks.length === 0) {
      return null;
    }

    let minCount = Infinity;
    const candidates: string[] = [];
    for (const pid of playerIdsWithTracks) {
      const c = this.selectionCounts[pid] || 0;
      if (c < minCount) {
        minCount = c;
        candidates.length = 0;
        candidates.push(pid);
      } else if (c === minCount) {
        candidates.push(pid);
      }
    }

    const chosenPlayerId = candidates[Math.floor(Math.random() * candidates.length)];
    const tracksForPlayer = playerToTracks[chosenPlayerId];
    const track = tracksForPlayer[Math.floor(Math.random() * tracksForPlayer.length)];
    const fromJellyfin = track.provider === 'jellyfin' && !!this.jellyfinSources[chosenPlayerId];
    const key = trackKey(track.name, track.artists);
    const ownerIds = Object.entries(this.playerTracks)
      .filter(([pid, list]) => pid === chosenPlayerId || (list || []).some((t) => trackKey(t.name, t.artists) === key))
      .map(([pid]) => pid);
    const selected = { track, playerId: chosenPlayerId, ownerIds, mediaKey: fromJellyfin ? randomUUID() : null };
    this.selectionCounts[chosenPlayerId] = (this.selectionCounts[chosenPlayerId] || 0) + 1;
    this.playedTrackIds.add(key);
    const name = track.name;
    const artists = track.artists;
    const deezer = (track.deezerId && (await getDeezerTrackById(track.deezerId))) || (await findDeezerTrack(name, artists));
    let finalPreviewUrl: string | null = deezer?.preview || null;
    let finalImageUrl = deezer?.image || track.imageUrl || '';
    if (selected.mediaKey) {
      const media = `roomId=${encodeURIComponent(this.id)}&key=${selected.mediaKey}`;
      finalPreviewUrl ||= `/api/proxy/jellyfin/stream?${media}`;
      finalImageUrl ||= `/api/proxy/jellyfin/image?${media}`;
    }

    this.currentRound += 1;

    return {
      selected,
      questionData: {
        track: {
          name,
          artists,
          album: track.albumName || '',
          image: finalImageUrl,
          preview_url: finalPreviewUrl
        },
        players: this.players.map((p) => ({ id: p.id, name: p.name })),
        round: this.currentRound,
        maxRounds: this.settings.maxRounds,
      }
    };
  }

  /** Points dégressifs sur toute la durée de la manche : MAX_POINTS au départ, MIN_POINTS à la fin. */
  public submitAnswer(playerId: string, answerPlayerId: string, nowMs: number): { correct: boolean; correctPlayerId: string; correctPlayerIds: string[] } {
    if (!this.currentQuestion || this.answeredPlayers.has(playerId)) {
      throw new Error("Action invalide.");
    }
    if (this.roundStartedAtMs === null || this.roundEndsAtMs === null || nowMs >= this.roundEndsAtMs) {
      throw new Error("Manche terminée.");
    }

    this.answeredPlayers.add(playerId);
    const isCorrect = this.currentQuestion.ownerIds.includes(answerPlayerId);
    const player = this.players.find((p) => p.id === playerId);

    const elapsedMs = Math.max(nowMs - this.roundStartedAtMs, 0);
    let points = 0;
    if (isCorrect && player) {
      const duration = this.roundEndsAtMs - this.roundStartedAtMs;
      const progress = Math.min(elapsedMs / duration, 1);
      points = Math.round(MAX_POINTS - (MAX_POINTS - MIN_POINTS) * progress);
      player.score += points;
    }

    const result = {
      correct: isCorrect,
      correctPlayerId: this.currentQuestion.playerId,
      correctPlayerIds: this.currentQuestion.ownerIds,
    };
    this.answers.set(playerId, { ...result, answerPlayerId, points, elapsedMs });
    return result;
  }

  public clearInactivityTimer(): void {
    if (this.inactivityTimeout) {
      clearTimeout(this.inactivityTimeout);
      this.inactivityTimeout = null;
    }
  }

  public resetForRound(): void {
    this.answeredPlayers = new Set<string>();
    this.answers = new Map();
    this.roundStartedAtMs = null;
    this.roundEndsAtMs = null;
    if (this.roundTimeout) {
      clearTimeout(this.roundTimeout);
      this.roundTimeout = null;
    }
  }

  public resetForGame(): void {
    this.resetForRound();
    this.currentRound = 0;
    this.playedTrackIds = new Set<string>();
    this.selectionCounts = {};
  }

  public getRoundState(nowMs: number) {
    // Un joueur en cours de reconnexion ne bloque pas la manche.
    const active = this.players.filter((p) => p.connected);
    const totalPlayers = active.length;
    const answeredCount = active.filter((p) => this.answeredPlayers.has(p.id)).length;
    const timeExpired = this.roundEndsAtMs !== null ? nowMs >= this.roundEndsAtMs : false;
    const allAnswered = totalPlayers > 0 ? answeredCount >= totalPlayers : false;
    const canProceed = timeExpired || allAnswered;

    const revealed = canProceed && !!this.currentQuestion;
    return {
      endsAtMs: this.roundEndsAtMs,
      // Temps restant et durée : le client cale son compte à rebours sans dépendre de son horloge.
      remainingMs: this.roundEndsAtMs !== null ? Math.max(this.roundEndsAtMs - nowMs, 0) : 0,
      durationMs: this.roundEndsAtMs !== null && this.roundStartedAtMs !== null ? this.roundEndsAtMs - this.roundStartedAtMs : 0,
      totalPlayers,
      answeredCount,
      // Qui a répondu (pas quoi) : affiché pendant la manche.
      answeredIds: [...this.answeredPlayers],
      timeExpired,
      allAnswered,
      canProceed,
      // Manche finie : la réponse et les réponses de chacun sont révélées à tous.
      correctPlayerIds: revealed ? this.currentQuestion!.ownerIds : null,
      answers: revealed
        ? [...this.answers.entries()].map(([playerId, a]) => ({
          playerId, answerPlayerId: a.answerPlayerId, correct: a.correct, points: a.points, elapsedMs: a.elapsedMs,
        }))
        : null,
    };
  }
}
