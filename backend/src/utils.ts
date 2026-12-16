import axios from 'axios';
import { timingSafeEqual } from 'crypto';

export const MAX_NAME_LENGTH = 20;
export const MAX_ROOM_PLAYERS = 10;
export const ROOM_CODE_LENGTH = 5;

export function sanitizeInput(text: unknown, maxLen = MAX_NAME_LENGTH): string {
  if (typeof text !== 'string') return '';
  // Valeur brute : Vue échappe à l'affichage, échapper ici affichait « &amp; » à l'écran.
  return text.trim().slice(0, maxLen);
}

/** Comparaison en temps constant sans fuite de longueur (buffers alignés sur la plus grande taille). */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  const len = Math.max(bufA.length, bufB.length, 1);
  const paddedA = Buffer.alloc(len);
  const paddedB = Buffer.alloc(len);
  bufA.copy(paddedA);
  bufB.copy(paddedB);
  return timingSafeEqual(paddedA, paddedB) && bufA.length === bufB.length;
}

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function getRoomCodeFromId(roomId: string | undefined): string {
  if (!roomId || typeof roomId !== 'string') return '';
  return roomId.startsWith('room-') ? roomId.slice(5).toUpperCase() : roomId.toUpperCase();
}

// Hôtes d'images que le navigateur peut charger (pochettes Spotify, YouTube, Deezer) : https seulement.
const IMAGE_HOSTS = ['scdn.co', 'ytimg.com', 'dzcdn.net'];

export function safeImageUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  try {
    const url = new URL(raw);
    const allowed = IMAGE_HOSTS.some((h) => url.hostname.endsWith(`.${h}`)) // sous-domaines seulement, comme la CSP https://*.<hôte>;
    return url.protocol === 'https:' && allowed && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

// Les recherches de début de manche bloquent le lancement : délai court, et résultats mis en cache.
const DEEZER_TIMEOUT_MS = 4_000;
const DEEZER_CACHE_MAX = 2_000;
type DeezerHit = { preview: string; image: string };
const deezerCache = new Map<string, DeezerHit | null>();

function cacheDeezer(key: string, value: DeezerHit | null): DeezerHit | null {
  if (deezerCache.size >= DEEZER_CACHE_MAX) deezerCache.delete(deezerCache.keys().next().value as string);
  deezerCache.set(key, value);
  return value;
}

/** Extrait d'un morceau Deezer connu ; l'id est numérique (validé à la réception), l'hôte est fixe. */
export const getDeezerTrackById = async (deezerId: string): Promise<DeezerHit | null> => {
  const key = `id:${deezerId}`;
  if (deezerCache.has(key)) return deezerCache.get(key)!;
  try {
    const { data } = await axios.get(`https://api.deezer.com/track/${encodeURIComponent(deezerId)}`, { timeout: DEEZER_TIMEOUT_MS });
    return cacheDeezer(key, data?.preview ? { preview: data.preview, image: data.album?.cover_medium || '' } : null);
  } catch (error: any) {
    console.error(`Erreur Deezer pour le morceau ${deezerId}:`, error.message);
  }
  return null; // erreur réseau : pas mise en cache, on retentera
};

// Minuscules, sans accents ni ponctuation : « Beyoncé » et « beyonce » se valent.
export const normalize = (text: string) => text.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Titre sans mentions annexes : « (Remastered) », « [Live] », « - Radio Edit ». Jamais vide. */
export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ') // parenthèses et crochets, où qu'ils soient
    .split(/\s[-–—]\s/)[0] // suffixe « - Remastered 2011 » (tiret entouré d'espaces : « Hi-Fi » reste entier)
    .trim();
  return cleaned || title.trim();
}

/** Premier artiste (« A, B », « A & B », « A feat. B ») ; les tirets du nom sont gardés (« Jay-Z »). */
export function primaryArtist(artists: string): string {
  const first = artists.split(/\s*(?:,|&|\/|;|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*/i)[0].trim();
  return first || artists.trim();
}

/** Clé d'un morceau indépendante du service : le même titre chez deux joueurs a la même clé. */
export function trackKey(name: string, artists: string): string {
  return `${normalize(primaryArtist(artists))}|${normalize(cleanTitle(name))}`;
}

function sameArtist(found: string, wanted: string): boolean {
  if (!found || !wanted) return false;
  if (found === wanted) return true;
  // Inclusion seulement pour un nom assez long : « jay » ne doit pas valider « jayz ».
  const [shorter, longer] = found.length < wanted.length ? [found, wanted] : [wanted, found];
  return shorter.length >= 4 && longer.includes(shorter);
}

export const findDeezerTrack = async (trackName: string, artistName: string): Promise<DeezerHit | null> => {
  const title = cleanTitle(trackName);
  const artist = primaryArtist(artistName);
  const key = `q:${trackKey(title, artist)}`;
  if (deezerCache.has(key)) return deezerCache.get(key)!;
  try {
    const wanted = normalize(artist);
    const response = await axios.get('https://api.deezer.com/search', {
      params: { q: `${artist} ${title}`, limit: 10 },
      timeout: DEEZER_TIMEOUT_MS,
    });

    // Le premier résultat peut être un autre artiste (reprise, homonyme) : on vérifie l'artiste.
    const item = (response.data?.data || []).find((d: any) => d?.preview && sameArtist(normalize(d?.artist?.name || ''), wanted));
    return cacheDeezer(key, item ? { preview: item.preview, image: item.album?.cover_medium || '' } : null);
  } catch (error: any) {
    console.error(`Erreur recherche Deezer pour "${artistName} - ${trackName}":`, error.message);
  }
  return null;
};

/** Vide le cache Deezer (tests). */
export function clearDeezerCache(): void {
  deezerCache.clear();
}
