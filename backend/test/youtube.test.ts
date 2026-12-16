import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import axios, { AxiosRequestConfig } from 'axios';
import { YouTubeProvider } from '../src/YouTubeProvider';

type MockHandler = (config: AxiosRequestConfig) => Promise<any>;

const originalAdapter = axios.defaults.adapter;
let mockHandler: MockHandler;

axios.defaults.adapter = async (config) => {
  return mockHandler(config);
};

after(() => {
  axios.defaults.adapter = originalAdapter;
});

beforeEach(() => {
  mockHandler = async (config) => ({
    data: {},
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  });
});

function ok(config: AxiosRequestConfig, data: any, status = 200) {
  return { data, status, statusText: 'OK', headers: {}, config };
}

test('YouTubeProvider : n\'affiche jamais le nom du compte utilisateur comme artiste et gère Topic/VEVO/tirets/repli', async () => {
  const provider = new YouTubeProvider();
  const userAccountName = 'Compte Perso Utilisateur';
  const userChannelId = 'UC_USER_123';

  mockHandler = async (config) => {
    const url = String(config.url || '');

    if (url === 'https://www.googleapis.com/youtube/v3/playlists') {
      return ok(config, {
        items: [
          {
            id: 'PL_USER',
            snippet: { channelId: userChannelId, title: 'Ma Playlist' },
          },
        ],
      });
    }

    if (url === 'https://www.googleapis.com/youtube/v3/channels') {
      return ok(config, {
        items: [
          {
            id: userChannelId,
            contentDetails: { relatedPlaylists: { likes: 'LL_LIKES' } },
          },
        ],
      });
    }

    if (url === 'https://www.googleapis.com/youtube/v3/playlistItems') {
      const playlistId = config.params?.playlistId;
      if (playlistId === 'LL_LIKES') {
        return ok(config, {
          items: [
            // 1. Vidéo sans tiret (YouTube Music - Topic) : playlistItem.snippet.channelTitle est le compte utilisateur !
            {
              snippet: {
                title: 'Get Lucky',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-topic' },
                thumbnails: { default: { url: 'https://i.ytimg.com/vi/vid-topic/default.jpg' } },
              },
            },
            // 2. Vidéo sans tiret publiée par une chaîne VEVO
            {
              snippet: {
                title: 'Bohemian Rhapsody (Official Video)',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-vevo' },
              },
            },
            // 3. Vidéo avec tiret (priorité au titre nettoyé)
            {
              snippet: {
                title: 'Stromae - Papaoutai (Official Video)',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-dash' },
              },
            },
          ],
        });
      }

      if (playlistId === 'PL_USER') {
        return ok(config, {
          items: [
            // Doublon d'une vidéo déjà vue dans LL_LIKES (doit être dédupliquée)
            {
              snippet: {
                title: 'Get Lucky',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-topic' },
              },
            },
            // 4a. video.snippet.channelTitle absent -> repli sur videoOwnerChannelTitle (jamais playlistItem.snippet.channelTitle)
            {
              snippet: {
                title: 'Midnight City',
                channelTitle: userAccountName,
                videoOwnerChannelTitle: 'M83 - Topic',
                videoOwnerChannelId: 'UC_M83',
                resourceId: { videoId: 'vid-owner-fallback' },
              },
            },
            // 4b. video.snippet.channelTitle et videoOwnerChannelTitle absents -> 'Artiste Inconnu' (jamais userAccountName)
            {
              snippet: {
                title: 'Untitled Track',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-no-channel' },
              },
            },
            // 5a. Upload personnel sans tiret -> 'Artiste Inconnu'
            {
              snippet: {
                title: 'Demo Song',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-own-notiret' },
              },
            },
            // 5b. Upload personnel avec tiret -> extrait artiste & titre du titre
            {
              snippet: {
                title: 'Artiste - Morceau',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-own-tiret' },
              },
            },
            // 6. Vidéo hors catégorie Musique (categoryId !== '10') -> ignorée
            {
              snippet: {
                title: 'Mon Vlog',
                channelTitle: userAccountName,
                resourceId: { videoId: 'vid-nonmusic' },
              },
            },
          ],
        });
      }
    }

    if (url === 'https://www.googleapis.com/youtube/v3/videos') {
      return ok(config, {
        items: [
          {
            id: 'vid-topic',
            snippet: {
              categoryId: '10',
              title: 'Get Lucky',
              channelId: 'UC_DAFT',
              channelTitle: 'Daft Punk - Topic',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid-topic/hqdefault.jpg' } },
            },
          },
          {
            id: 'vid-vevo',
            snippet: {
              categoryId: '10',
              title: 'Bohemian Rhapsody (Official Video)',
              channelId: 'UC_QUEEN',
              channelTitle: 'QueenVEVO',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid-vevo/hqdefault.jpg' } },
            },
          },
          {
            id: 'vid-dash',
            snippet: {
              categoryId: '10',
              title: 'Stromae - Papaoutai (Official Video)',
              channelId: 'UC_STROMAE',
              channelTitle: 'StromaeVEVO',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid-dash/hqdefault.jpg' } },
            },
          },
          {
            id: 'vid-owner-fallback',
            snippet: {
              categoryId: '10',
              title: 'Midnight City',
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid-owner-fallback/hqdefault.jpg' } },
            },
          },
          {
            id: 'vid-no-channel',
            snippet: {
              categoryId: '10',
              title: 'Untitled Track',
              thumbnails: { default: { url: 'https://i.ytimg.com/vi/vid-no-channel/default.jpg' } },
            },
          },
          {
            id: 'vid-own-notiret',
            snippet: {
              categoryId: '10',
              title: 'Demo Song',
              channelId: userChannelId,
              channelTitle: userAccountName,
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid-own-notiret/hqdefault.jpg' } },
            },
          },
          {
            id: 'vid-own-tiret',
            snippet: {
              categoryId: '10',
              title: 'Artiste - Morceau',
              channelId: userChannelId,
              channelTitle: userAccountName,
              thumbnails: { high: { url: 'https://i.ytimg.com/vi/vid-own-tiret/hqdefault.jpg' } },
            },
          },
          {
            id: 'vid-nonmusic',
            snippet: {
              categoryId: '22',
              title: 'Mon Vlog',
              channelId: userChannelId,
              channelTitle: userAccountName,
            },
          },
        ],
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const recent = await provider.getUserRecentTracks('fake-token');
  const top = await provider.getUserTopTracks('fake-token');

  assert.equal(recent.length, 7);
  assert.equal(top.length, 7);

  // Vérifie l'ordre (likes d'abord, puis playlists) et qu'aucun artiste ne contient le nom du compte
  for (const track of recent) {
    assert.notEqual(track.artists, userAccountName);
    assert.equal(track.provider, 'youtube');
  }

  assert.deepEqual(
    recent.map((t) => ({ id: t.id, name: t.name, artists: t.artists, imageUrl: t.imageUrl })),
    [
      {
        id: 'vid-topic',
        name: 'Get Lucky',
        artists: 'Daft Punk',
        imageUrl: 'https://i.ytimg.com/vi/vid-topic/hqdefault.jpg',
      },
      {
        id: 'vid-vevo',
        name: 'Bohemian Rhapsody',
        artists: 'Queen',
        imageUrl: 'https://i.ytimg.com/vi/vid-vevo/hqdefault.jpg',
      },
      {
        id: 'vid-dash',
        name: 'Papaoutai',
        artists: 'Stromae',
        imageUrl: 'https://i.ytimg.com/vi/vid-dash/hqdefault.jpg',
      },
      {
        id: 'vid-owner-fallback',
        name: 'Midnight City',
        artists: 'M83',
        imageUrl: 'https://i.ytimg.com/vi/vid-owner-fallback/hqdefault.jpg',
      },
      {
        id: 'vid-no-channel',
        name: 'Untitled Track',
        artists: 'Artiste Inconnu',
        imageUrl: 'https://i.ytimg.com/vi/vid-no-channel/default.jpg',
      },
      {
        id: 'vid-own-notiret',
        name: 'Demo Song',
        artists: 'Artiste Inconnu',
        imageUrl: 'https://i.ytimg.com/vi/vid-own-notiret/hqdefault.jpg',
      },
      {
        id: 'vid-own-tiret',
        name: 'Morceau',
        artists: 'Artiste',
        imageUrl: 'https://i.ytimg.com/vi/vid-own-tiret/hqdefault.jpg',
      },
    ]
  );
});

test('YouTubeProvider : gère les cas limites (aucune playlist, erreur getUserChannelInfo, titre avec tiret vide)', async () => {
  const provider = new YouTubeProvider();

  // Cas 1 : aucune playlist et échec de /channels
  mockHandler = async (config) => {
    const url = String(config.url || '');
    if (url === 'https://www.googleapis.com/youtube/v3/playlists') {
      return ok(config, { items: [] });
    }
    if (url === 'https://www.googleapis.com/youtube/v3/channels') {
      throw new Error('Channels unavailable');
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  assert.deepEqual(await provider.getUserTopTracks('fake-token'), []);

  // Cas 2 : titre commençant par '-' (partie artiste vide) -> repli sur la chaîne vidéo
  mockHandler = async (config) => {
    const url = String(config.url || '');
    if (url === 'https://www.googleapis.com/youtube/v3/playlists') {
      return ok(config, { items: [{ id: 'PL_1', snippet: { channelId: 'UC_ME' } }] });
    }
    if (url === 'https://www.googleapis.com/youtube/v3/channels') {
      return ok(config, { items: [] });
    }
    if (url === 'https://www.googleapis.com/youtube/v3/playlistItems') {
      return ok(config, {
        items: [
          {
            snippet: {
              title: '- Intro',
              channelTitle: 'Mon Compte',
              resourceId: { videoId: 'vid-leading-dash' },
            },
          },
        ],
      });
    }
    if (url === 'https://www.googleapis.com/youtube/v3/videos') {
      return ok(config, {
        items: [
          {
            id: 'vid-leading-dash',
            snippet: {
              categoryId: '10',
              title: '- Intro',
              channelId: 'UC_ARTIST',
              channelTitle: 'Justice',
            },
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const tracks = await provider.getUserRecentTracks('fake-token');
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].name, '- Intro');
  assert.equal(tracks[0].artists, 'Justice');
});
