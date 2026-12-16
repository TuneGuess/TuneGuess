import axios from 'axios';
import { randomBytes } from 'crypto';
import { GenericTrack, MusicProvider } from './MusicProvider';
import { cleanTitle, primaryArtist } from './utils';

const LISTENBRAINZ_API_BASE = 'https://api.listenbrainz.org/1';
const USER_AGENT = 'TuneGuess/1.0 (https://github.com/TuneGuess/TuneGuess)';
const MAX_USERNAME_LENGTH = 64;
const MAX_TRACKS = 20;
const BATCH_SIZE = 5;

interface RawTrack {
  name: string;
  artist: string;
  album: string;
}

export class ListenBrainzProvider implements MusicProvider {
  public getAuthorizationUrl(): string {
    throw new Error("ListenBrainz est configuré en mode API publique via le nom d'utilisateur. Pas de connexion requise.");
  }

  public async getAccessToken(code: string): Promise<string> {
    throw new Error('Pas besoin de token pour le mode public ListenBrainz.');
  }

  private normalizeUsername(raw: string): string {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
    const username = decoded.trim();
    if (
      !username ||
      username.length > MAX_USERNAME_LENGTH ||
      username === '.' ||
      username === '..' ||
      /[\r\n\0/\\]/.test(username)
    ) {
      throw Object.assign(new Error("Nom d'utilisateur ListenBrainz invalide"), {
        code: 'LISTENBRAINZ_INVALID_USER',
      });
    }
    return username;
  }

  /**
   * Récupère les morceaux les plus écoutés d'un utilisateur ListenBrainz.
   * @param username Le nom d'utilisateur ListenBrainz passé à la place du token
   */
  public async getUserTopTracks(username: string): Promise<GenericTrack[]> {
    const user = this.normalizeUsername(username);
    const response = await axios.get(`${LISTENBRAINZ_API_BASE}/stats/user/${encodeURIComponent(user)}/recordings`, {
      params: { count: 25, range: 'all_time' },
      headers: { 'User-Agent': USER_AGENT },
    });

    if (response.status === 204 || !Array.isArray(response.data?.payload?.recordings)) {
      return [];
    }

    const rawTracks: RawTrack[] = [];
    for (const r of response.data.payload.recordings) {
      const name = typeof r?.track_name === 'string' ? r.track_name.trim() : '';
      const artist = typeof r?.artist_name === 'string' ? r.artist_name.trim() : '';
      const album = typeof r?.release_name === 'string' ? r.release_name.trim() : '';
      if (name && artist) {
        rawTracks.push({ name, artist, album });
      }
    }

    return this.enrichTracksWithDeezer(rawTracks);
  }

  /**
   * Récupère les morceaux récents (historique) d'un utilisateur ListenBrainz.
   * @param username Le nom d'utilisateur ListenBrainz passé à la place du token
   */
  public async getUserRecentTracks(username: string): Promise<GenericTrack[]> {
    const user = this.normalizeUsername(username);
    const response = await axios.get(`${LISTENBRAINZ_API_BASE}/user/${encodeURIComponent(user)}/listens`, {
      params: { count: 40 },
      headers: { 'User-Agent': USER_AGENT },
    });

    const listens = Array.isArray(response.data?.payload?.listens) ? response.data.payload.listens : [];
    const rawTracks: RawTrack[] = [];
    for (const listen of listens) {
      const meta = listen?.track_metadata;
      const name = typeof meta?.track_name === 'string' ? meta.track_name.trim() : '';
      const artist = typeof meta?.artist_name === 'string' ? meta.artist_name.trim() : '';
      const album = typeof meta?.release_name === 'string' ? meta.release_name.trim() : '';
      if (name && artist) {
        rawTracks.push({ name, artist, album });
      }
    }

    return this.enrichTracksWithDeezer(rawTracks);
  }

  /**
   * Enrichit les morceaux ListenBrainz avec les extraits audio et pochettes de l'API Deezer.
   */
  private async enrichTracksWithDeezer(rawTracks: RawTrack[]): Promise<GenericTrack[]> {
    const uniqueRaw: RawTrack[] = [];
    const seenRaw = new Set<string>();
    for (const track of rawTracks) {
      const key = `${track.artist.toLowerCase().trim()}::${track.name.toLowerCase().trim()}`;
      if (!seenRaw.has(key)) {
        seenRaw.add(key);
        uniqueRaw.push(track);
      }
    }

    const genericTracks: GenericTrack[] = [];
    const seenIds = new Set<string>();

    for (let i = 0; i < uniqueRaw.length && genericTracks.length < MAX_TRACKS; i += BATCH_SIZE) {
      const found = await Promise.all(uniqueRaw.slice(i, i + BATCH_SIZE).map((track) => this.findOnDeezer(track)));
      for (const track of found) {
        if (track && !seenIds.has(track.id)) {
          seenIds.add(track.id);
          genericTracks.push(track);
          if (genericTracks.length >= MAX_TRACKS) break;
        }
      }
    }

    return genericTracks.slice(0, MAX_TRACKS);
  }

  private async searchDeezer(artist: string, name: string): Promise<any | null> {
    const safeArtist = artist.replace(/"/g, '').trim();
    const safeName = name.replace(/"/g, '').trim();
    if (!safeArtist || !safeName) return null;

    const query = `artist:"${safeArtist}" track:"${safeName}"`;
    const deezerSearch = await axios.get('https://api.deezer.com/search', {
      params: { q: query, limit: 1 },
    });
    return deezerSearch.data?.data?.[0] || null;
  }

  private async findOnDeezer(track: RawTrack): Promise<GenericTrack | null> {
    try {
      let deezerTrack = await this.searchDeezer(track.artist, track.name);

      if (!deezerTrack?.preview) {
        const cleanTrack = cleanTitle(track.name);
        const cleanArtist = primaryArtist(track.artist);
        if (cleanTrack && cleanArtist && (cleanTrack !== track.name || cleanArtist !== track.artist)) {
          deezerTrack = await this.searchDeezer(cleanArtist, cleanTrack);
        }
      }

      if (!deezerTrack?.preview) return null;

      return {
        id: `listenbrainz-${deezerTrack.id || randomBytes(6).toString('hex')}`,
        provider: 'listenbrainz',
        name: track.name,
        artists: track.artist,
        albumName: track.album || deezerTrack.album?.title || '',
        imageUrl: deezerTrack.album?.cover_medium || '',
        previewUrl: deezerTrack.preview,
        deezerId: deezerTrack.id ? String(deezerTrack.id) : undefined,
      };
    } catch {
      return null;
    }
  }
}
