import path from 'path';
import dotenv from 'dotenv';
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import http from 'http';
import { randomBytes } from 'crypto';
import { Server, Socket } from 'socket.io';
import axios from 'axios';

import { Player } from './Player';
import { parseTrackPayload, Room } from './Room';
import { RoomManager } from './RoomManager';
import { safeEqual, sanitizeInput } from './utils';
import { isPrivateAddress } from './outbound';
import { SpotifyProvider } from './SpotifyProvider';
import { JellyfinProvider } from './JellyfinProvider';
import { YouTubeProvider } from './YouTubeProvider';
import { LastFmProvider } from './lastFmProvider';
import { ListenBrainzProvider } from './ListenBrainzProvider';

const app = express();
// Aucune requête sortante sans délai : un fournisseur qui ne répond plus ne bloque pas le serveur.
axios.defaults.timeout = 10_000;
// TRUST_PROXY : relais dont on croit X-Forwarded-For (syntaxe `trust proxy` d'Express, ex.
// le sous-réseau Docker de Caddy→nginx, ou un nombre de sauts ; pas « uniquelocal », qui couvre le LAN). Absent : IP du socket.
const TRUST_PROXY = process.env.TRUST_PROXY?.trim();
if (TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(TRUST_PROXY) ? Number(TRUST_PROXY) : TRUST_PROXY);

/** IP du client d'une requête brute (socket.io), même règle que req.ip d'Express. */
function clientIp(req: http.IncomingMessage): string {
  const trust = app.get('trust proxy fn') as (addr: string, i: number) => boolean;
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map((a) => a.trim()).filter(Boolean);
  const chain = [req.socket.remoteAddress || '', ...forwarded.reverse()];
  let i = 0;
  while (i < chain.length - 1 && trust(chain[i], i)) i++;
  return chain[i];
}

// shortcut: compteurs en mémoire du processus, à remplacer par un store partagé si plusieurs instances.
function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, windowMs).unref();
  return (key: string): boolean => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    return ++entry.count <= limit;
  };
}

function httpRateLimit(limit: number, windowMs: number) {
  const allow = rateLimiter(limit, windowMs);
  return (req: Request, res: Response, next: NextFunction) => {
    if (allow(req.ip || '')) return next();
    res.status(429).json({ error: 'Trop de requêtes, réessayez dans une minute.' });
  };
}

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:5173';
const CORS_ORIGIN = process.env.CORS_ORIGIN || FRONTEND_URL;
const PORT = Number(process.env.PORT) || 5000;

// Seule l'origine du front est autorisée ; localhost en plus hors production (Vite en dev).
const corsOrigins: (string | RegExp)[] = [CORS_ORIGIN];
if (process.env.NODE_ENV !== 'production') corsOrigins.push(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/);

app.use(cors({ origin: corsOrigins }));
app.use(express.json());
// Limites par IP : une partie de 10 joueurs sur un même wifi partage une seule IP.
// Le proxy média (extraits et pochettes, requêtes Range) a sa propre limite, bien plus haute.
const apiLimit = httpRateLimit(600, 60_000);
app.use('/api/proxy', httpRateLimit(3000, 60_000));
app.use(['/api', '/auth'], (req, res, next) => (req.originalUrl.startsWith('/api/proxy/') ? next() : apiLimit(req, res, next)));

// --- SEO ENDPOINTS ---
app.get('/sitemap.xml', (req: Request, res: Response) => {
  res.header('Content-Type', 'application/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <!-- Page d'accueil -->
  <url>
    <loc>${FRONTEND_URL}/</loc>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <!-- Mentions légales / Confidentialité -->
  <url>
    <loc>${FRONTEND_URL}/legal</loc>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>
  <!-- Crédits -->
  <url>
    <loc>${FRONTEND_URL}/credits</loc>
    <changefreq>monthly</changefreq>
    <priority>0.3</priority>
  </url>
</urlset>`);
});

app.get('/robots.txt', (req: Request, res: Response) => {
  res.header('Content-Type', 'text/plain');
  res.send(`User-agent: *
Allow: /

Sitemap: ${FRONTEND_URL}/sitemap.xml`);
});

const spotifyProvider = new SpotifyProvider();
const jellyfinProvider = new JellyfinProvider();
const youtubeProvider = new YouTubeProvider();
const lastFmProvider = new LastFmProvider();
const listenBrainzProvider = new ListenBrainzProvider();

// --- SPOTIFY / YOUTUBE AUTHENTICATION ---
// `state` aléatoire gardé dans un cookie HttpOnly (anti-CSRF de connexion) ; le jeton
// revient au front dans le fragment (#), jamais envoyé au serveur ni écrit dans les journaux.
for (const [name, provider] of [['spotify', spotifyProvider], ['youtube', youtubeProvider]] as const) {
  const stateCookie = `oauth_state_${name}`;

  app.get(`/auth/${name}/login`, (req: Request, res: Response) => {
    const state = randomBytes(16).toString('hex');
    res.cookie(stateCookie, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: FRONTEND_URL.startsWith('https:'),
      maxAge: 10 * 60 * 1000,
      path: '/auth',
    });
    res.redirect(provider.getAuthorizationUrl(state));
  });

  app.get(`/auth/${name}/callback`, async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : null;
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const expected = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${stateCookie}=([^;]+)`))?.[1];
    res.clearCookie(stateCookie, { path: '/auth' });
    if (!expected || !safeEqual(state, expected)) {
      res.status(400).send("Requête d'authentification invalide");
      return;
    }
    if (!code) {
      res.status(400).send("Code manquant");
      return;
    }
    try {
      const access_token = await provider.getAccessToken(code);
      res.redirect(`${FRONTEND_URL}#provider=${name}&token=${encodeURIComponent(access_token)}`);
    } catch (error: any) {
      console.error(`Erreur Callback ${name}:`, error.message);
      res.status(500).send("Erreur d'authentification");
    }
  });
}

// --- JELLYFIN AUTHENTICATION ---
app.post('/auth/jellyfin/initiate', async (req: Request, res: Response) => {
  const { serverUrl } = req.body;
  if (!serverUrl) {
    res.status(400).json({ error: "serverUrl manquant" });
    return;
  }
  try {
    const data = await jellyfinProvider.initiateQuickConnect(serverUrl);
    res.json(data);
  } catch (error: any) {
    console.error("Erreur d'initialisation Jellyfin:", error.message);
    res.status(502).json({ error: "Serveur Jellyfin injoignable" });
  }
});

app.post('/auth/jellyfin/authenticate', async (req: Request, res: Response) => {
  const { serverUrl, secret } = req.body;
  if (!serverUrl || !secret) {
    res.status(400).json({ error: "Paramètres manquants" });
    return;
  }
  try {
    const data = await jellyfinProvider.pollQuickConnect(serverUrl, secret);
    res.json(data); // returns { token, userId, serverId } or null if not yet authenticated
  } catch (error: any) {
    console.error("Erreur d'authentification Jellyfin:", error.message);
    res.status(502).json({ error: "Serveur Jellyfin injoignable" });
  }
});

// --- UNIFIED TRACKS API ---
// Le corps de la réponse amont n'est jamais renvoyé : seul un code d'erreur sort.
function handleProviderError(res: Response, error: any, defaultMessage: string, provider: string) {
  const upstreamStatus = error.response?.status;
  let status = upstreamStatus === 401 || upstreamStatus === 403 ? upstreamStatus : 502;

  let code = 'API_ERROR';
  if (provider === 'spotify') {
    if (status === 403) {
      code = 'SPOTIFY_WHITELIST_ERROR';
    } else if (status === 401) {
      code = 'SPOTIFY_UNAUTHORIZED';
    }
  } else if (provider === 'youtube') {
    if (status === 401 || status === 403) {
      code = 'YOUTUBE_UNAUTHORIZED';
    }
  } else if (provider === 'jellyfin') {
    if (status === 401 || status === 403) {
      code = 'JELLYFIN_UNAUTHORIZED';
    } else if (['ENOTFOUND', 'ECONNREFUSED', 'ERR_BAD_RESPONSE', 'ECONNABORTED', 'EADDRBLOCKED'].includes(error.code)) {
      code = 'JELLYFIN_CONNECTION_ERROR';
    }
  } else if (provider === 'listenbrainz') {
    if (upstreamStatus === 404) {
      status = 404;
      code = 'LISTENBRAINZ_NOT_FOUND';
    } else if (error.code === 'LISTENBRAINZ_INVALID_USER') {
      status = 400;
      code = 'LISTENBRAINZ_NOT_FOUND';
    }
  }

  res.status(status).json({
    error: defaultMessage,
    code
  });
}

// Jeton du fournisseur (ou pseudo Last.fm / ListenBrainz) en en-tête : jamais dans l'URL ni les journaux d'accès.
function bearerToken(req: Request): string {
  return (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
}

app.get('/api/tracks/top', async (req: Request, res: Response) => {
  const token = bearerToken(req);
  const provider = (req.query.provider as string) || 'spotify';
  const serverUrl = req.query.serverUrl as string;
  const userId = req.query.userId as string;

  if (!token) {
    res.status(400).json({ error: "Token manquant" });
    return;
  }

  try {
    let tracks;
    if (provider === 'jellyfin') {
      tracks = await jellyfinProvider.getUserTopTracks(token, { serverUrl, userId });
    } else if (provider === 'youtube') {
      tracks = await youtubeProvider.getUserTopTracks(token);
    } else if (provider === 'lastfm') {
      tracks = await lastFmProvider.getUserTopTracks(token);
    } else if (provider === 'listenbrainz') {
      tracks = await listenBrainzProvider.getUserTopTracks(token);
    } else {
      tracks = await spotifyProvider.getUserTopTracks(token);
    }
    res.json(tracks);
  } catch (error: any) {
    console.error("Erreur top tracks:", error.message);
    handleProviderError(res, error, "Impossible de récupérer les tops morceaux", provider);
  }
});

app.get('/api/tracks/recent', async (req: Request, res: Response) => {
  const token = bearerToken(req);
  const provider = (req.query.provider as string) || 'spotify';
  const serverUrl = req.query.serverUrl as string;
  const userId = req.query.userId as string;

  if (!token) {
    res.status(400).json({ error: "Token manquant" });
    return;
  }

  try {
    let tracks;
    if (provider === 'jellyfin') {
      tracks = await jellyfinProvider.getUserRecentTracks(token, { serverUrl, userId });
    } else if (provider === 'youtube') {
      tracks = await youtubeProvider.getUserRecentTracks(token);
    } else if (provider === 'lastfm') {
      tracks = await lastFmProvider.getUserRecentTracks(token);
    } else if (provider === 'listenbrainz') {
      tracks = await listenBrainzProvider.getUserRecentTracks(token);
    } else {
      tracks = await spotifyProvider.getUserRecentTracks(token);
    }
    res.json(tracks);
  } catch (error: any) {
    console.error("Erreur morceaux récents:", error.message);
    handleProviderError(res, error, "Impossible de récupérer les morceaux récents", provider);
  }
});

// --- JELLYFIN PROXY ENDPOINTS (SECURITY & PRIVACY) ---
// Seul l'extrait de la manche en cours est servi, désigné par une clé opaque ; l'URL est reconstruite ici.
const MAX_PROXY_BYTES = 50 * 1024 * 1024;
const PROXY_TYPES = { stream: /^(audio\/|application\/octet-stream)/, image: /^image\/(?!svg)/ };

app.get('/api/proxy/jellyfin/:kind', async (req: Request, res: Response) => {
  const kind = req.params.kind as string;
  const { roomId, key } = req.query;
  const room = typeof roomId === 'string' ? roomManager.getRoomById(roomId) : null;
  const question = room?.status === 'playing' ? room.currentQuestion : null;
  const source = question ? room!.jellyfinSources[question.playerId] : undefined;
  if ((kind !== 'stream' && kind !== 'image') || !question?.mediaKey || question.mediaKey !== key || !source) {
    res.status(404).send("Média introuvable");
    return;
  }

  try {
    const range = kind === 'stream' && typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const upstream = await jellyfinProvider.fetchMedia(source.serverUrl, source.token, question.track.id, kind, range);
    if (!PROXY_TYPES[kind].test(String(upstream.headers['content-type'] || ''))) {
      upstream.data.destroy();
      res.status(502).send("Média invalide");
      return;
    }

    res.status(upstream.status);
    for (const header of ['content-type', 'content-range', 'accept-ranges', 'content-length']) {
      if (upstream.headers[header]) res.setHeader(header, upstream.headers[header] as string);
    }
    let bytes = 0;
    upstream.data.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_PROXY_BYTES) {
        upstream.data.destroy();
        res.destroy(); // réponse coupée nettement, jamais laissée pendante
      }
    });
    res.on('close', () => upstream.data.destroy());
    upstream.data.pipe(res);
  } catch (error: any) {
    console.error(`Erreur proxy ${kind} Jellyfin:`, error.message);
    res.status(502).send("Média indisponible");
  }
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: corsOrigins }
});

const roomManager = new RoomManager();

const ADMIN_SESSION_COOKIE = 'tuneguess_admin_session';
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_ADMIN_SESSIONS = 50;
const adminSessions = new Map<string, number>();

function readCookie(req: Request, name: string): string | undefined {
  return req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];
}

function requireAdminNetwork(req: Request, res: Response): string | null {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    res.status(503).json({ error: 'Admin désactivé : ADMIN_PASSWORD non défini' });
    return null;
  }

  // IP du client (socket, ou X-Forwarded-For des seuls relais TRUST_PROXY ; jamais l'en-tête Host).
  if (!isPrivateAddress(req.ip || '')) {
    res.status(403).json({ error: 'Forbidden: Admin access is only allowed from local or Tailscale connections' });
    return null;
  }

  return password;
}

function hasValidAdminSession(req: Request): boolean {
  const sessionId = readCookie(req, ADMIN_SESSION_COOKIE);
  if (!sessionId) return false;
  const expiresAt = adminSessions.get(sessionId);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    adminSessions.delete(sessionId);
    return false;
  }
  return true;
}

// Sans ADMIN_PASSWORD, l'admin est désactivé (le jeu, lui, continue de tourner).
export function adminAuth(req: Request, res: Response, next: NextFunction) {
  const password = requireAdminNetwork(req, res);
  if (!password) return;

  if (hasValidAdminSession(req)) {
    next();
    return;
  }

  const token = bearerToken(req);
  if (!token || !safeEqual(token, password)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

function getRoomSummary(room: Room) {
  return {
    id: room.id,
    code: room.code,
    name: room.name,
    status: room.status,
    creatorId: room.creatorId,
    currentRound: room.currentRound,
    players: room.players.map((player) => ({
      id: player.id,
      name: player.name,
      score: player.score,
      isHost: player.isHost,
      platformConnected: player.platformConnected,
    })),
    settings: room.settings,
  };
}

app.use('/admin', httpRateLimit(30, 60_000));

app.post('/admin/login', (req: Request, res: Response) => {
  const password = requireAdminNetwork(req, res);
  if (!password) return;

  const candidate = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!candidate || !safeEqual(candidate, password)) {
    res.status(401).json({ error: 'Mot de passe invalide' });
    return;
  }

  const now = Date.now();
  for (const [id, expiresAt] of adminSessions) {
    if (expiresAt <= now) adminSessions.delete(id);
  }
  if (adminSessions.size >= MAX_ADMIN_SESSIONS) {
    const oldest = adminSessions.keys().next().value;
    if (oldest) adminSessions.delete(oldest);
  }

  const sessionId = randomBytes(32).toString('hex');
  adminSessions.set(sessionId, now + ADMIN_SESSION_TTL_MS);
  res.cookie(ADMIN_SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: ADMIN_SESSION_TTL_MS,
    path: '/admin',
  });
  res.json({ ok: true });
});

app.post('/admin/logout', (req: Request, res: Response) => {
  if (!requireAdminNetwork(req, res)) return;

  const sessionId = readCookie(req, ADMIN_SESSION_COOKIE);
  if (sessionId) adminSessions.delete(sessionId);
  res.clearCookie(ADMIN_SESSION_COOKIE, { path: '/admin' });
  res.json({ ok: true });
});

app.use('/admin', adminAuth);

app.get('/admin/rooms', (req: Request, res: Response) => {
  const rooms = roomManager.getAllRooms().map(getRoomSummary);
  res.json(rooms);
});

app.get('/admin/rooms/:roomId', (req: Request, res: Response) => {
  const roomId = req.params.roomId as string;
  const room = roomManager.getRoomById(roomId);
  if (!room) {
    res.status(404).json({ error: 'Room introuvable' });
    return;
  }
  res.json(getRoomSummary(room));
});

app.patch('/admin/rooms/:roomId/players/:playerId', (req: Request, res: Response) => {
  const roomId = req.params.roomId as string;
  const playerId = req.params.playerId as string;
  const room = roomManager.getRoomById(roomId);
  const { name } = req.body as { name?: string };
  if (!room) {
    res.status(404).json({ error: 'Room introuvable' });
    return;
  }
  if (!sanitizeInput(name)) {
    res.status(400).json({ error: 'Nom invalide' });
    return;
  }
  const player = room.players.find((p) => p.id === playerId);
  if (!player) {
    res.status(404).json({ error: 'Joueur introuvable' });
    return;
  }
  player.name = sanitizeInput(name);
  emitRoomPlayers(room);
  res.json(getRoomSummary(room));
});

app.post('/admin/rooms/:roomId/players/:playerId/kick', (req: Request, res: Response) => {
  const roomId = req.params.roomId as string;
  const playerId = req.params.playerId as string;
  const room = roomManager.getRoomById(roomId);
  if (!room) {
    res.status(404).json({ error: 'Room introuvable' });
    return;
  }
  const player = room.players.find((p) => p.id === playerId);
  if (!player) {
    res.status(404).json({ error: 'Joueur introuvable' });
    return;
  }

  const socketToKick = socketOf(room, playerId);
  if (socketToKick) {
    detachSocket(socketToKick, room.id);
    socketToKick.emit('kicked', { message: "Vous avez été exclu du salon par l'administrateur." });
  }
  removePlayerFromRoom(room, playerId);
  res.json({ success: true });
});

app.delete('/admin/rooms/:roomId', (req: Request, res: Response) => {
  const roomId = req.params.roomId as string;
  const room = roomManager.getRoomById(roomId);
  if (!room) {
    res.status(404).json({ error: 'Room introuvable' });
    return;
  }

  closeRoom(room, "Le salon a été fermé par l'administrateur.");
  res.json({ success: true });
});

function broadcastActiveRooms() {
  io.emit('active_rooms', roomManager.getPublicRoomList());
}

function getSocketRoom(socket: Socket) {
  return roomManager.getRoomById(socket.data.roomId);
}

/** Socket qui porte actuellement le joueur (il change à chaque reconnexion). */
function socketOf(room: Room, playerId: string): Socket | undefined {
  const socketId = room.socketIds[playerId];
  return socketId ? io.sockets.sockets.get(socketId) : undefined;
}

/** Détache un socket de son salon, sans toucher au joueur. */
function detachSocket(socket: Socket, roomId: string) {
  socket.leave(roomId);
  if (socket.data.roomId === roomId) {
    socket.data.roomId = null;
    socket.data.playerId = null;
  }
}

/** Retire définitivement un joueur ; supprime le salon s'il est vide, sinon prévient les autres. */
function removePlayerFromRoom(room: Room, playerId: string) {
  room.removePlayer(playerId);
  if (!roomManager.deleteRoomIfEmpty(room.id)) {
    emitRoomPlayers(room);
    if (room.status === 'waiting') io.to(room.id).emit('room_settings', room.settings);
    if (room.status === 'playing') emitRoundState(room);
  }
  broadcastActiveRooms();
}

/** Ferme le salon et renvoie chaque joueur encore connecté au lobby avec un message. */
function closeRoom(room: Room, message: string) {
  for (const player of room.players) {
    const socket = socketOf(room, player.id);
    if (!socket) continue;
    detachSocket(socket, room.id);
    socket.emit('room_closed', { message });
  }
  roomManager.deleteRoom(room.id);
  broadcastActiveRooms();
}

// Un socket n'occupe qu'un salon : il quitte l'ancien avant d'en créer ou d'en rejoindre un autre.
function leaveCurrentRoom(socket: Socket) {
  const roomId = socket.data.roomId;
  const playerId = socket.data.playerId;
  if (!roomId) return;
  detachSocket(socket, roomId);
  const room = roomManager.getRoomById(roomId);
  if (room && playerId) removePlayerFromRoom(room, playerId);
}

// Délai pendant lequel un joueur déconnecté (réseau, veille, F5) garde sa place et son score.
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS) || 60_000;

function handleDisconnect(socket: Socket) {
  const roomId = socket.data.roomId;
  const playerId = socket.data.playerId;
  if (!roomId || !playerId) return;
  const room = roomManager.getRoomById(roomId);
  const player = room?.players.find((p) => p.id === playerId);
  if (!room || !player || room.socketIds[playerId] !== socket.id) return;

  player.connected = false;
  room.clearDisconnectTimer(playerId);
  room.disconnectTimers[playerId] = setTimeout(() => {
    delete room.disconnectTimers[playerId];
    if (roomManager.getRoomById(room.id) === room && !player.connected) removePlayerFromRoom(room, playerId);
  }, RECONNECT_GRACE_MS);
  room.disconnectTimers[playerId].unref();
  emitRoomPlayers(room);
  if (room.status === 'playing') emitRoundState(room);
}

function joinPayload(room: Room, playerId: string, rejoined = false) {
  return {
    roomId: room.id,
    code: room.code,
    name: room.name,
    settings: room.settings,
    isHost: room.players.find((p) => p.id === playerId)?.isHost ?? false,
    playerId,
    // Secret propre à ce joueur : permet de reprendre sa place après une coupure.
    sessionToken: room.sessionTokens[playerId],
    rejoined,
  };
}

// Événements qui créent un salon, stockent des données ou appellent Deezer.
const COSTLY_EVENTS = new Set(['create_room', 'join_room', 'rejoin_room', 'store_tracks', 'start_game', 'next_round']);
const allowSocketEvent = rateLimiter(30, 60_000);
// Par IP : un client qui ouvre des dizaines de sockets ne multiplie pas ses salons.
// 20 connexions laissent un salon complet (10 joueurs) derrière une même box, onglets en plus.
const MAX_CONNECTIONS_PER_IP = 20;
const connectionsPerIp = new Map<string, number>();
const allowCreateRoom = rateLimiter(10, 60_000);

function emitRoomPlayers(room: Room) {
  io.to(room.id).emit('update_players', room.publicPlayers());
}

function emitRoundState(room: Room) {
  io.to(room.id).emit('round_state', room.getRoundState(Date.now()));
}

function startRoundTimer(room: Room) {
  const now = Date.now();
  const durationMs = Math.max(10, Math.min(120, Math.floor(room.settings.roundDuration))) * 1000;
  room.roundStartedAtMs = now;
  room.roundEndsAtMs = now + durationMs;

  if (room.roundTimeout) {
    clearTimeout(room.roundTimeout);
    room.roundTimeout = null;
  }

  room.roundTimeout = setTimeout(() => {
    emitRoundState(room);
  }, durationMs);
  room.roundTimeout.unref();
}

function endGame(room: Room) {
  io.to(room.id).emit('game_over', {
    players: room.publicPlayers().sort((a, b) => b.score - a.score),
  });
  room.status = 'waiting';
  room.currentQuestion = null;
  room.currentQuestionData = null;
  room.resetForRound();
  startInactivityTimer(room);
  broadcastActiveRooms();
}

// Verrou : la recherche Deezer est asynchrone, deux start_game/next_round simultanés
// lanceraient sinon deux manches et compteraient deux tours.
async function selectNextQuestionLocked(room: Room) {
  room.advancing = true;
  // La recherche de l'extrait peut prendre quelques secondes : les joueurs voient que ça charge.
  io.to(room.id).emit('round_loading');
  try {
    return await room.selectNextQuestion();
  } finally {
    room.advancing = false;
  }
}

function startQuestion(room: Room, result: NonNullable<Awaited<ReturnType<Room['selectNextQuestion']>>>) {
  room.currentQuestion = result.selected;
  room.currentQuestionData = result.questionData;
  startRoundTimer(room);
  io.to(room.id).emit('new_question', result.questionData);
  emitRoundState(room);
}

// Délai avant fermeture automatique d'une room inactive
const INACTIVITY_WAITING_MS = 30 * 60 * 1000;  // 30 min en salle d'attente
const INACTIVITY_PLAYING_MS = 2 * 60 * 60 * 1000; // 2h en cours de partie

function startInactivityTimer(room: Room) {
  room.clearInactivityTimer();

  const delayMs = room.status === 'playing' ? INACTIVITY_PLAYING_MS : INACTIVITY_WAITING_MS;

  room.inactivityTimeout = setTimeout(() => {
    console.log(`Room ${room.code} fermée pour inactivité (statut: ${room.status})`);
    room.inactivityTimeout = null;
    closeRoom(room, 'Le salon a été fermé pour inactivité.');
  }, delayMs);
  room.inactivityTimeout.unref(); // le serveur HTTP garde le processus en vie, pas les minuteries de salon
}

io.use((socket, next) => {
  const ip = clientIp(socket.request);
  const count = connectionsPerIp.get(ip) || 0;
  if (count >= MAX_CONNECTIONS_PER_IP) {
    next(new Error('Trop de connexions depuis cette adresse.'));
    return;
  }
  connectionsPerIp.set(ip, count + 1);
  socket.data.ip = ip;
  socket.on('disconnect', () => {
    const left = (connectionsPerIp.get(ip) || 1) - 1;
    if (left > 0) connectionsPerIp.set(ip, left);
    else connectionsPerIp.delete(ip);
  });
  next();
});

io.on('connection', (socket: Socket) => {
  console.log('Connexion socket:', socket.id);

  socket.use(([event], next) => {
    if (COSTLY_EVENTS.has(event) && !allowSocketEvent(socket.id)) {
      socket.emit('room_error', { message: 'Trop de requêtes, réessayez dans une minute.' });
      return;
    }
    // Toute action d'un joueur repousse la fermeture pour inactivité (sauf le rafraîchissement automatique du lobby).
    const room = event === 'list_active_rooms' ? null : getSocketRoom(socket);
    if (room) startInactivityTimer(room);
    next();
  });

  socket.on('list_active_rooms', () => {
    socket.emit('active_rooms', roomManager.getPublicRoomList());
  });

  socket.on('create_room', ({ roomName, playerName }: { roomName: unknown; playerName: unknown }) => {
    const safePlayerName = sanitizeInput(playerName);
    const safeRoomName = sanitizeInput(roomName) || 'Partie sans nom';

    if (!safePlayerName) {
      socket.emit('room_error', { message: 'Pseudo invalide.' });
      return;
    }

    if (!allowCreateRoom(socket.data.ip)) {
      socket.emit('room_error', { message: 'Trop de salons créés depuis cette adresse, réessayez dans une minute.' });
      return;
    }
    let room: Room;
    try {
      room = roomManager.createRoom(safeRoomName, socket.id, safePlayerName);
    } catch (err: any) {
      socket.emit('room_error', { message: err.message });
      return;
    }
    leaveCurrentRoom(socket);
    socket.data.roomId = room.id;
    socket.data.playerId = socket.id;
    socket.join(room.id);
    startInactivityTimer(room);

    socket.emit('room_joined', joinPayload(room, socket.id));
    emitRoomPlayers(room);
    broadcastActiveRooms();
  });

  socket.on('join_room', ({ roomCode, playerName }: { roomCode: unknown; playerName: unknown }) => {
    const safePlayerName = sanitizeInput(playerName);
    if (!safePlayerName) {
      socket.emit('room_error', { message: 'Pseudo invalide.' });
      return;
    }

    const room = roomManager.findRoomByCode(roomCode);
    if (!room) {
      socket.emit('room_error', { message: 'Salon introuvable.' });
      return;
    }
    if (room.status !== 'waiting') {
      socket.emit('room_error', { message: 'La partie est déjà en cours.' });
      return;
    }

    try {
      const newPlayer = new Player(socket.id, safePlayerName, 0, false);
      room.addPlayer(newPlayer, socket.id); // refuse aussi le salon où l'on est déjà
      leaveCurrentRoom(socket);

      socket.data.roomId = room.id;
      socket.data.playerId = newPlayer.id;
      socket.join(room.id);

      socket.emit('room_joined', joinPayload(room, newPlayer.id));
      io.to(room.id).emit('room_settings', room.settings);
      emitRoomPlayers(room);
      startInactivityTimer(room);
      broadcastActiveRooms();
    } catch (err: any) {
      socket.emit('room_error', { message: err.message });
    }
  });

  // Reprise de place après une coupure (réseau, veille, rechargement de la page).
  socket.on('rejoin_room', (payload: { roomId?: unknown; sessionToken?: unknown }) => {
    const room = typeof payload?.roomId === 'string' ? roomManager.getRoomById(payload.roomId) : null;
    const player = room?.findPlayerBySession(payload?.sessionToken);
    if (!room || !player) {
      socket.emit('rejoin_failed', { message: "Votre place dans le salon n'existe plus." });
      return;
    }
    if (socket.data.roomId !== room.id) leaveCurrentRoom(socket);

    // La même session ouverte ailleurs (onglet dupliqué) : l'ancien socket perd la place.
    const previous = socketOf(room, player.id);
    if (previous && previous.id !== socket.id) {
      detachSocket(previous, room.id);
      previous.emit('room_closed', { message: 'Vous avez rejoint ce salon depuis un autre onglet.' });
    }

    room.clearDisconnectTimer(player.id);
    player.connected = true;
    room.socketIds[player.id] = socket.id;
    socket.data.roomId = room.id;
    socket.data.playerId = player.id;
    socket.join(room.id);

    socket.emit('room_joined', joinPayload(room, player.id, true));
    emitRoomPlayers(room);
    if (room.status === 'playing' && room.currentQuestionData) {
      socket.emit('new_question', room.currentQuestionData);
      const answer = room.answers.get(player.id);
      if (answer) socket.emit('answer_result', { correct: answer.correct, correctPlayerId: answer.correctPlayerId, correctPlayerIds: answer.correctPlayerIds });
      emitRoundState(room);
    }
  });

  socket.on('update_settings', (settings: any) => {
    const room = getSocketRoom(socket);
    if (!room || room.creatorId !== socket.data.playerId) return;

    if (settings && typeof settings === 'object') {
      if (typeof settings.maxRounds === 'number') {
        room.settings.maxRounds = Math.min(50, Math.max(1, Math.floor(settings.maxRounds)));
      }
      if (typeof settings.roundDuration === 'number') {
        room.settings.roundDuration = Math.min(120, Math.max(10, Math.floor(settings.roundDuration)));
      }
    }

    io.to(room.id).emit('room_settings', room.settings);
  });

  socket.on('store_tracks', (payload: unknown) => {
    const room = getSocketRoom(socket);
    if (!room) return;
    const parsed = parseTrackPayload(payload);
    if (!parsed) {
      socket.emit('room_error', { message: 'Liste de morceaux invalide.' });
      return;
    }
    room.storeTracks(socket.data.playerId, parsed.tracks, parsed.jellyfin);
    emitRoomPlayers(room);
  });

  socket.on('start_game', async () => {
    const room = getSocketRoom(socket);
    if (!room) return;
    if (room.creatorId !== socket.data.playerId) return;
    if (room.players.length < 2) return;
    if (room.status === 'playing' || room.advancing) return;

    room.status = 'playing';
    room.resetForGame();
    startInactivityTimer(room); // délai « en partie »
    broadcastActiveRooms();

    const result = await selectNextQuestionLocked(room);
    // Salon fermé ou partie arrêtée pendant la recherche Deezer.
    if (roomManager.getRoomById(room.id) !== room || room.status !== 'playing') return;
    if (!result) {
      room.status = 'waiting';
      startInactivityTimer(room);
      broadcastActiveRooms();
      io.to(room.id).emit('no_tracks');
      return;
    }
    startQuestion(room, result);
  });

  socket.on('next_round', async () => {
    const room = getSocketRoom(socket);
    if (!room || room.status !== 'playing' || room.advancing) return;
    if (room.creatorId !== socket.data.playerId) return;

    const roundState = room.getRoundState(Date.now());
    if (!roundState.canProceed) {
      socket.emit('room_error', { message: "Impossible de passer à la suite : tous les joueurs n'ont pas répondu et le temps n'est pas écoulé." });
      return;
    }

    if (room.currentRound >= room.settings.maxRounds) {
      endGame(room);
      return;
    }

    room.resetForRound();
    const result = await selectNextQuestionLocked(room);
    if (roomManager.getRoomById(room.id) !== room || room.status !== 'playing') return;
    // Plus aucun morceau inédit : la partie se termine au lieu de rester bloquée.
    if (!result) {
      endGame(room);
      return;
    }
    startQuestion(room, result);
  });

  socket.on('answer', (payload: { playerId?: unknown }) => {
    const room = getSocketRoom(socket);
    const me = socket.data.playerId;
    const answerPlayerId = payload?.playerId;
    if (!room || !me || !room.currentQuestion || room.answeredPlayers.has(me) || typeof answerPlayerId !== 'string') return;

    try {
      const res = room.submitAnswer(me, answerPlayerId, Date.now());
      socket.emit('answer_result', res);
      emitRoomPlayers(room);

      if (room.getRoundState(Date.now()).allAnswered && room.roundTimeout) {
        clearTimeout(room.roundTimeout);
        room.roundTimeout = null;
      }
      emitRoundState(room);
    } catch {
      // Réponse hors délai ou en double : ignorée.
    }
  });

  socket.on('leave_room', () => {
    if (!socket.data.roomId) return;
    leaveCurrentRoom(socket);
    socket.emit('left_room');
  });

  socket.on('disconnect', () => handleDisconnect(socket));
});

// Les tests importent le module et écoutent eux-mêmes sur un port libre.
if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Serveur TuneGuess sur http://127.0.0.1:${PORT}`);
  });
}

export { app, server, io, roomManager };
