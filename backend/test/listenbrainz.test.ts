import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'net';
import axios, { AxiosRequestConfig } from 'axios';
import { io, server } from '../src/server';
import { ListenBrainzProvider } from '../src/ListenBrainzProvider';
import { parseTrackPayload } from '../src/Room';

type MockHandler = (config: AxiosRequestConfig) => Promise<any>;

let mockHandler: MockHandler;

axios.defaults.adapter = async (config) => {
  return mockHandler(config);
};

let base = '';
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  io.close();
  server.close();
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

function httpError(config: AxiosRequestConfig, status: number) {
  return Object.assign(new Error(`HTTP ${status}`), {
    response: { status, data: {}, headers: {}, config },
  });
}

test('ListenBrainzProvider : getAuthorizationUrl et getAccessToken refusés', async () => {
  const provider = new ListenBrainzProvider();
  assert.throws(() => provider.getAuthorizationUrl(), /mode API publique/);
  await assert.rejects(() => provider.getAccessToken('code'), /Pas besoin de token/);
});

test('ListenBrainzProvider : validation du nom d\'utilisateur', async () => {
  const provider = new ListenBrainzProvider();
  for (const bad of ['', '   ', '.', '..', 'a/b', 'a\\b', 'a\nb', 'a\0b', 'x'.repeat(65)]) {
    await assert.rejects(
      () => provider.getUserRecentTracks(bad),
      (err: any) => err.code === 'LISTENBRAINZ_INVALID_USER',
      `devrait refuser ${JSON.stringify(bad)}`
    );
  }
});

test('ListenBrainzProvider : getUserRecentTracks enrichit, déduplique, nettoie et plafonne à 20', async () => {
  const provider = new ListenBrainzProvider();
  const seenUserAgents: string[] = [];
  const requestedUrls: string[] = [];
  const deezerQueries: string[] = [];

  mockHandler = async (config) => {
    const url = String(config.url || '');
    requestedUrls.push(url);
    if (url.startsWith('https://api.listenbrainz.org/1/user/')) {
      seenUserAgents.push(String((config.headers as any)?.['User-Agent'] || ''));
      const listens = [
        // Doublon exact (casse différente)
        { track_metadata: { track_name: 'Blinding Lights', artist_name: 'The Weeknd', release_name: 'After Hours' } },
        { track_metadata: { track_name: 'blinding lights', artist_name: 'the weeknd', release_name: 'After Hours' } },
        // Métadonnées incomplètes ignorées
        { track_metadata: { track_name: '', artist_name: 'Artiste' } },
        { track_metadata: { track_name: 'Titre', artist_name: '' } },
        // Nécessite repli sur titre/artiste nettoyés
        { track_metadata: { track_name: 'Around the World (Radio Edit)', artist_name: 'Daft Punk & Friends' } },
        // Morceau sans extrait audio sur Deezer (ignoré)
        { track_metadata: { track_name: 'No Preview Track', artist_name: 'Unknown' } },
        // Erreur Deezer sur ce morceau (ignoré sans faire échouer le lot)
        { track_metadata: { track_name: 'Deezer Throws', artist_name: 'Boom' } },
        // Deux titres différents résolus vers le même id Deezer -> dédupliqués
        { track_metadata: { track_name: 'Variant One', artist_name: 'Same Artist' } },
        { track_metadata: { track_name: 'Variant Two', artist_name: 'Same Artist' } },
        // 22 autres titres valides pour vérifier le plafond à 20
        ...Array.from({ length: 22 }, (_, i) => ({
          track_metadata: { track_name: `Track ${i}`, artist_name: `Artist ${i}` },
        })),
      ];
      return ok(config, { payload: { listens } });
    }

    if (url === 'https://api.deezer.com/search') {
      const q = String(config.params?.q || '');
      deezerQueries.push(q);
      if (q.includes('Blinding Lights')) {
        return ok(config, {
          data: [{
            id: 1001,
            preview: 'https://cdnt-preview.dzcdn.net/1001.mp3',
            album: { title: 'After Hours DZ', cover_medium: 'https://cdn-images.dzcdn.net/1001.jpg' },
          }],
        });
      }
      if (q === 'artist:"Daft Punk & Friends" track:"Around the World (Radio Edit)"') {
        return ok(config, { data: [] });
      }
      if (q === 'artist:"Daft Punk" track:"Around the World"') {
        return ok(config, {
          data: [{
            id: 1002,
            preview: 'https://cdnt-preview.dzcdn.net/1002.mp3',
            album: { title: 'Homework', cover_medium: 'https://cdn-images.dzcdn.net/1002.jpg' },
          }],
        });
      }
      if (q.includes('No Preview Track')) {
        return ok(config, { data: [{ id: 1003, preview: '' }] });
      }
      if (q.includes('Deezer Throws')) {
        throw new Error('Deezer temporary failure');
      }
      if (q.includes('Variant One') || q.includes('Variant Two')) {
        return ok(config, {
          data: [{
            id: 1004,
            preview: 'https://cdnt-preview.dzcdn.net/1004.mp3',
            album: { title: 'Single', cover_medium: 'https://cdn-images.dzcdn.net/1004.jpg' },
          }],
        });
      }
      const match = q.match(/Track (\d+)/);
      const idx = match ? Number(match[1]) : 0;
      return ok(config, {
        data: [{
          id: 2000 + idx,
          preview: `https://cdnt-preview.dzcdn.net/${2000 + idx}.mp3`,
          album: { title: `Album ${idx}`, cover_medium: `https://cdn-images.dzcdn.net/${2000 + idx}.jpg` },
        }],
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  // Nom d'utilisateur déjà encodé en URI avec espace et accent
  const tracks = await provider.getUserRecentTracks(encodeURIComponent('Jean Écoute'));
  assert.equal(seenUserAgents[0], 'TuneGuess/1.0 (https://github.com/TuneGuess/TuneGuess)');
  assert.equal(requestedUrls[0], 'https://api.listenbrainz.org/1/user/Jean%20%C3%89coute/listens');
  assert.equal(tracks.length, 20);

  assert.deepEqual(tracks[0], {
    id: 'listenbrainz-1001',
    provider: 'listenbrainz',
    name: 'Blinding Lights',
    artists: 'The Weeknd',
    albumName: 'After Hours',
    imageUrl: 'https://cdn-images.dzcdn.net/1001.jpg',
    previewUrl: 'https://cdnt-preview.dzcdn.net/1001.mp3',
    deezerId: '1001',
  });

  assert.equal(tracks[1].id, 'listenbrainz-1002');
  assert.equal(tracks[1].albumName, 'Homework');
  assert.equal(tracks.filter((t) => t.id === 'listenbrainz-1004').length, 1);

  // Le doublon de "Blinding Lights" n'a pas déclenché une seconde recherche Deezer
  assert.equal(deezerQueries.filter((q) => q.toLowerCase().includes('blinding lights')).length, 1);
  // Le repli nettoyé a bien été appelé
  assert.ok(deezerQueries.includes('artist:"Daft Punk" track:"Around the World"'));
});

test('ListenBrainzProvider : % malformé conservé et getUserTopTracks gère 204 et 200', async () => {
  const provider = new ListenBrainzProvider();
  const urls: string[] = [];

  mockHandler = async (config) => {
    const url = String(config.url || '');
    urls.push(url);
    if (url.includes('/stats/user/user%25bad/recordings')) {
      return ok(config, '', 204);
    }
    if (url.includes('/stats/user/alice/recordings')) {
      return ok(config, {
        payload: {
          recordings: [
            { track_name: 'Top Song', artist_name: 'Top Artist', release_name: 'Top Album' },
            { track_name: '', artist_name: 'Ignored' },
          ],
        },
      });
    }
    if (url === 'https://api.deezer.com/search') {
      return ok(config, {
        data: [{
          id: 42,
          preview: 'https://cdnt-preview.dzcdn.net/42.mp3',
          album: { cover_medium: 'https://cdn-images.dzcdn.net/42.jpg' },
        }],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const empty = await provider.getUserTopTracks('user%bad');
  assert.deepEqual(empty, []);
  assert.ok(urls[0].endsWith('/stats/user/user%25bad/recordings'));

  const top = await provider.getUserTopTracks('alice');
  assert.equal(top.length, 1);
  assert.equal(top[0].id, 'listenbrainz-42');
  assert.equal(top[0].provider, 'listenbrainz');
  assert.equal(top[0].albumName, 'Top Album');
});

test('Routes HTTP /api/tracks/*?provider=listenbrainz', async () => {
  mockHandler = async (config) => {
    const url = String(config.url || '');
    if (url.includes('/user/nobody/') || url.includes('/stats/user/nobody/')) {
      throw httpError(config, 404);
    }
    if (url.includes('/user/boom/')) {
      throw httpError(config, 500);
    }
    if (url.includes('/user/validuser/listens')) {
      return ok(config, {
        payload: {
          listens: [{ track_metadata: { track_name: 'Song A', artist_name: 'Artist A' } }],
        },
      });
    }
    if (url.includes('/stats/user/validuser/recordings')) {
      return ok(config, {
        payload: {
          recordings: [{ track_name: 'Song B', artist_name: 'Artist B' }],
        },
      });
    }
    if (url === 'https://api.deezer.com/search') {
      return ok(config, {
        data: [{
          id: 77,
          preview: 'https://cdnt-preview.dzcdn.net/77.mp3',
          album: { title: 'Album', cover_medium: 'https://cdn-images.dzcdn.net/77.jpg' },
        }],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // Token manquant -> 400
  const missing = await fetch(`${base}/api/tracks/recent?provider=listenbrainz`);
  assert.equal(missing.status, 400);

  // Utilisateur valide (recent + top) -> 200
  const recentRes = await fetch(`${base}/api/tracks/recent?provider=listenbrainz`, {
    headers: { Authorization: 'Bearer validuser' },
  });
  assert.equal(recentRes.status, 200);
  const recentBody = await recentRes.json() as any[];
  assert.equal(recentBody.length, 1);
  assert.equal(recentBody[0].provider, 'listenbrainz');

  const topRes = await fetch(`${base}/api/tracks/top?provider=listenbrainz`, {
    headers: { Authorization: 'Bearer validuser' },
  });
  assert.equal(topRes.status, 200);
  const topBody = await topRes.json() as any[];
  assert.equal(topBody.length, 1);
  assert.equal(topBody[0].name, 'Song B');

  // Utilisateur inconnu (ListenBrainz 404) -> 404 + LISTENBRAINZ_NOT_FOUND
  const notFound = await fetch(`${base}/api/tracks/recent?provider=listenbrainz`, {
    headers: { Authorization: 'Bearer nobody' },
  });
  assert.equal(notFound.status, 404);
  assert.equal((await notFound.json() as any).code, 'LISTENBRAINZ_NOT_FOUND');

  const topNotFound = await fetch(`${base}/api/tracks/top?provider=listenbrainz`, {
    headers: { Authorization: 'Bearer nobody' },
  });
  assert.equal(topNotFound.status, 404);
  assert.equal((await topNotFound.json() as any).code, 'LISTENBRAINZ_NOT_FOUND');

  // Pseudo invalide ('..') -> 400 + LISTENBRAINZ_NOT_FOUND
  const invalid = await fetch(`${base}/api/tracks/recent?provider=listenbrainz`, {
    headers: { Authorization: 'Bearer ..' },
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json() as any).code, 'LISTENBRAINZ_NOT_FOUND');

  // Erreur amont 500 -> 502 + API_ERROR
  const upstreamFail = await fetch(`${base}/api/tracks/recent?provider=listenbrainz`, {
    headers: { Authorization: 'Bearer boom' },
  });
  assert.equal(upstreamFail.status, 502);
  assert.equal((await upstreamFail.json() as any).code, 'API_ERROR');
});

test('parseTrackPayload accepte le provider listenbrainz', () => {
  const parsed = parseTrackPayload({
    tracks: [
      {
        id: 'listenbrainz-42',
        provider: 'listenbrainz',
        name: 'Track Name',
        artists: 'Artist Name',
        albumName: 'Album Name',
        imageUrl: 'https://cdn-images.dzcdn.net/42.jpg',
        deezerId: '42',
      },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.tracks.length, 1);
  assert.equal(parsed.tracks[0].provider, 'listenbrainz');
  assert.equal(parsed.tracks[0].id, 'listenbrainz-42');
  assert.equal(parsed.tracks[0].deezerId, '42');
});
