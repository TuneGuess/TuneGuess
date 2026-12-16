import axios from 'axios';
import querystring from 'querystring';
import { MusicProvider, GenericTrack } from './MusicProvider';

export class YouTubeProvider implements MusicProvider {
  private clientId = process.env.GOOGLE_CLIENT_ID;
  private clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  private redirectUri = process.env.GOOGLE_REDIRECT_URI || 
    (process.env.REDIRECT_URI 
      ? process.env.REDIRECT_URI.replace('/auth/spotify/callback', '/auth/youtube/callback')
      // Même origine que le front (Vite relaie /auth) : le cookie d'état posé au départ revient au retour.
      : `${process.env.FRONTEND_URL || 'http://localhost:5173'}/auth/youtube/callback`);


  public getAuthorizationUrl(state: string): string {
    const scope = 'https://www.googleapis.com/auth/youtube.readonly';
    return 'https://accounts.google.com/o/oauth2/v2/auth?' +
      querystring.stringify({
        response_type: 'code',
        client_id: this.clientId,
        scope: scope,
        redirect_uri: this.redirectUri,
        state,
      });
  }

  public async getAccessToken(code: string): Promise<string> {
    const response = await axios({
      method: 'post',
      url: 'https://oauth2.googleapis.com/token',
      data: querystring.stringify({
        code: code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUri,
        grant_type: 'authorization_code'
      }),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    });

    return response.data.access_token;
  }

  private cleanYouTubeTitle(title: string, channel: string): { name: string; artists: string } {
    const clean = title
      .replace(/\((Official|Lyric|Music|Audio|HD|4K|HQ)\s*(Video|Audio|Clip|Movie|Film)?\)/gi, '')
      .replace(/\[(Official|Lyric|Music|Audio|HD|4K|HQ)\s*(Video|Audio|Clip|Movie|Film)?\]/gi, '')
      .replace(/official\s*(video|audio|clip)?/gi, '')
      .trim();

    const parts = clean.split(/[-–]/);
    if (parts.length >= 2) {
      const artistPart = parts[0].trim();
      const titlePart = parts.slice(1).join('-').trim();
      if (artistPart && titlePart) {
        return {
          artists: artistPart,
          name: titlePart
        };
      }
    }

    const cleanChannel = channel
      .replace(/\s*[-–]\s*Topic$/i, '')
      .replace(/VEVO$/i, '')
      .trim();

    return {
      artists: cleanChannel || 'Artiste Inconnu',
      name: clean
    };
  }

  private async getUserChannelInfo(token: string): Promise<{ channelId?: string; likesPlaylistId?: string }> {
    const response = await axios.get('https://www.googleapis.com/youtube/v3/channels', {
      params: {
        part: 'contentDetails',
        mine: true
      },
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const channel = response.data.items?.[0];
    return {
      channelId: channel?.id,
      likesPlaylistId: channel?.contentDetails?.relatedPlaylists?.likes,
    };
  }

  private async getAllLibraryTracks(token: string): Promise<GenericTrack[]> {
    try {
      // 1. Récupérer toutes les playlists créées par l'utilisateur
      const playlistsResponse = await axios.get('https://www.googleapis.com/youtube/v3/playlists', {
        params: {
          part: 'snippet',
          mine: true,
          maxResults: 50
        },
        headers: { 'Authorization': `Bearer ${token}` }
      });

      const playlists = playlistsResponse.data.items || [];
      const playlistIds = playlists.map((p: any) => p.id);
      let userChannelId: string | undefined = playlists[0]?.snippet?.channelId;

      // Ajouter la playlist des vidéos J'aime (likes) au début pour privilégier la nouveauté/récence
      try {
        const { channelId, likesPlaylistId } = await this.getUserChannelInfo(token);
        if (channelId) {
          userChannelId = channelId;
        }
        if (likesPlaylistId && !playlistIds.includes(likesPlaylistId)) {
          playlistIds.unshift(likesPlaylistId);
        }
      } catch (err) {
        // Ignorer si pas de likes playlist
      }

      if (playlistIds.length === 0) {
        return [];
      }

      // 2. Récupérer les items de toutes les playlists (limité aux 15 premières pour éviter les surcoûts)
      const targetIds = playlistIds.slice(0, 15);
      const playlistItemsPromises = targetIds.map((playlistId: string) =>
        axios.get('https://www.googleapis.com/youtube/v3/playlistItems', {
          params: {
            part: 'snippet',
            playlistId: playlistId,
            maxResults: 50
          },
          headers: { 'Authorization': `Bearer ${token}` }
        }).catch(err => {
          console.warn(`Impossible de lire les items de la playlist ${playlistId}:`, err.message);
          return { data: { items: [] } };
        })
      );

      const responses = await Promise.all(playlistItemsPromises);

      // 3. De-dupliquer les vidéos par videoId
      const videoMap = new Map<string, any>();
      for (const res of responses) {
        const items = res.data?.items || [];
        for (const item of items) {
          const videoId = item.snippet?.resourceId?.videoId;
          if (videoId && !videoMap.has(videoId)) {
            videoMap.set(videoId, item);
          }
        }
      }

      const uniqueVideoIds = Array.from(videoMap.keys());
      if (uniqueVideoIds.length === 0) {
        return [];
      }

      // 4. Filtrer les vidéos pour n'avoir que la catégorie Musique (ID 10)
      const musicVideos = new Map<string, any>();
      const chunkSize = 50;
      const chunks: string[][] = [];
      for (let i = 0; i < uniqueVideoIds.length; i += chunkSize) {
        chunks.push(uniqueVideoIds.slice(i, i + chunkSize));
      }

      const videoDetailsPromises = chunks.map(chunk =>
        axios.get('https://www.googleapis.com/youtube/v3/videos', {
          params: {
            part: 'snippet',
            id: chunk.join(',')
          },
          headers: { 'Authorization': `Bearer ${token}` }
        }).catch(err => {
          console.warn("Erreur lors de la récupération des détails des vidéos:", err.message);
          return { data: { items: [] } };
        })
      );

      const videoDetailsResponses = await Promise.all(videoDetailsPromises);
      for (const res of videoDetailsResponses) {
        const items = res.data?.items || [];
        for (const item of items) {
          if (item.snippet?.categoryId === '10') {
            musicVideos.set(item.id, item);
          }
        }
      }

      // 5. Construire les objets GenericTrack
      const tracks: GenericTrack[] = [];
      for (const videoId of uniqueVideoIds) {
        const video = musicVideos.get(videoId);
        if (!video) {
          continue;
        }
        const videoSnippet = video.snippet || {};
        const playlistSnippet = videoMap.get(videoId)?.snippet || {};
        const rawTitle = videoSnippet.title || playlistSnippet.title || '';
        const uploaderChannelId = videoSnippet.channelId || playlistSnippet.videoOwnerChannelId;
        const isOwnUpload = Boolean(userChannelId && uploaderChannelId && uploaderChannelId === userChannelId);
        // Ne jamais utiliser playlistSnippet.channelTitle : c'est le nom du propriétaire de la playlist (compte connecté).
        const channelTitle = isOwnUpload
          ? ''
          : (videoSnippet.channelTitle || playlistSnippet.videoOwnerChannelTitle || '');
        const imageUrl =
          videoSnippet.thumbnails?.high?.url ||
          videoSnippet.thumbnails?.default?.url ||
          playlistSnippet.thumbnails?.high?.url ||
          playlistSnippet.thumbnails?.default?.url ||
          '';

        const { name, artists } = this.cleanYouTubeTitle(rawTitle, channelTitle);

        tracks.push({
          id: videoId,
          provider: 'youtube',
          name: name,
          artists: artists,
          albumName: 'YouTube Music',
          imageUrl: imageUrl,
          previewUrl: null
        });
      }

      return tracks;
    } catch (error: any) {
      console.error("Erreur dans getAllLibraryTracks:", error.message);
      throw error;
    }
  }

  public async getUserTopTracks(token: string): Promise<GenericTrack[]> {
    try {
      const allTracks = await this.getAllLibraryTracks(token);
      return allTracks.slice(0, 50);
    } catch (error: any) {
      console.error("Erreur YouTube getUserTopTracks:", error.message);
      throw error;
    }
  }

  public async getUserRecentTracks(token: string): Promise<GenericTrack[]> {
    try {
      const allTracks = await this.getAllLibraryTracks(token);
      return allTracks.slice(0, 30);
    } catch (error: any) {
      console.error("Erreur YouTube getUserRecentTracks:", error.message);
      throw error;
    }
  }
}
