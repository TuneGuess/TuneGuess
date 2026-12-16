import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import axios, { AxiosRequestConfig } from 'axios';
import { Room } from '../src/Room';
import { Player } from '../src/Player';
import {
  cleanTitle,
  clearDeezerCache,
  findDeezerTrack,
  getDeezerTrackById,
  getRoomCodeFromId,
  primaryArtist,
  safeEqual,
  safeImageUrl,
  sanitizeInput,
} from '../src/utils';

// Deezer simulé : chaque test fixe sa réponse, et on compte les appels pour vérifier le cache.
type Handler = (config: AxiosRequestConfig) => unknown;
let handler: Handler;
let calls = 0;
axios.defaults.adapter = async (config) => {
  calls++;
  const data = await handler(config);
  return { data, status: 200, statusText: 'OK', headers: {}, config } as never;
};

beforeEach(() => {
  clearDeezerCache();
  calls = 0;
});

test('cleanTitle : garde le titre quand il ne reste rien après nettoyage', () => {
  assert.equal(cleanTitle('(Intro)'), '(Intro)');
  assert.equal(cleanTitle('Hi-Fi - Remastered 2011'), 'Hi-Fi');
  assert.equal(primaryArtist('Jay-Z feat. Alicia Keys'), 'Jay-Z');
});

test('utilitaires : entrées invalides', () => {
  assert.equal(sanitizeInput(42), '');
  assert.equal(sanitizeInput('  Léa  '), 'Léa');
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('', ''), true);
  assert.equal(getRoomCodeFromId(undefined), '');
  assert.equal(getRoomCodeFromId('room-abcde'), 'ABCDE');
  assert.equal(getRoomCodeFromId('xyz'), 'XYZ');
  assert.equal(safeImageUrl('http://i.scdn.co/a.jpg'), undefined);
  assert.equal(safeImageUrl('https://user:pw@i.scdn.co/a.jpg'), undefined);
  assert.equal(safeImageUrl('pas une url'), undefined);
  assert.equal(safeImageUrl('https://i.scdn.co/a.jpg'), 'https://i.scdn.co/a.jpg');
});

test('findDeezerTrack : ignore un autre artiste et met le résultat en cache', async () => {
  handler = () => ({
    data: [
      { preview: 'https://x/autre.mp3', artist: { name: 'Jay' }, album: {} },
      { preview: 'https://x/bon.mp3', artist: { name: 'Jay-Z' }, album: { cover_medium: 'https://x/c.jpg' } },
    ],
  });
  const hit = await findDeezerTrack('Empire State of Mind (Live)', 'Jay-Z, Alicia Keys');
  assert.deepEqual(hit, { preview: 'https://x/bon.mp3', image: 'https://x/c.jpg' });
  await findDeezerTrack('Empire State of Mind', 'Jay-Z');
  assert.equal(calls, 1, 'la seconde recherche vient du cache');
});

test('findDeezerTrack : « jay » ne valide pas « jayz », aucun résultat → null', async () => {
  handler = () => ({ data: [{ preview: 'https://x/a.mp3', artist: { name: 'Jayz' } }, { artist: { name: 'Jay' } }] });
  assert.equal(await findDeezerTrack('Titre', 'Jay'), null);
  handler = () => ({});
  assert.equal(await findDeezerTrack('Autre', 'Quelqu’un'), null);
});

test('Deezer en panne : null, sans planter', async () => {
  handler = () => {
    throw new Error('réseau');
  };
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await findDeezerTrack('Titre', 'Artiste'), null);
    assert.equal(await getDeezerTrackById('123'), null);
  } finally {
    console.error = original;
  }
});

test('getDeezerTrackById : extrait absent → null, résultat mis en cache', async () => {
  handler = () => ({ album: {} });
  assert.equal(await getDeezerTrackById('1'), null);
  handler = () => ({ preview: 'https://x/p.mp3', album: { cover_medium: 'https://x/c.jpg' } });
  assert.deepEqual(await getDeezerTrackById('2'), { preview: 'https://x/p.mp3', image: 'https://x/c.jpg' });
  await getDeezerTrackById('2');
  assert.equal(calls, 2);
});

test('Room : session, départ de l’hôte et code du salon', () => {
  const room = new Room('abcde', 'Salon', 'a');
  assert.equal(room.code, 'ABCDE');
  assert.equal(new Room('room-fghij', 'Salon', 'a').code, 'FGHIJ');

  const a = new Player('a', 'Léa', 0, true);
  const b = new Player('b', 'Tom');
  const tokenA = room.addPlayer(a);
  room.addPlayer(b, 'socket-b');
  assert.throws(() => room.addPlayer(new Player('c', 'Zoé'), 'socket-b'), /déjà dans ce salon/);

  assert.equal(room.findPlayerBySession(tokenA), a);
  assert.equal(room.findPlayerBySession('inconnu'), null);
  assert.equal(room.findPlayerBySession(42), null);
  assert.equal(room.findPlayerBySession(''), null);

  room.removePlayer('a');
  assert.equal(room.creatorId, 'b');
  assert.equal(b.isHost, true);
  assert.equal(room.findPlayerBySession(tokenA), null, 'le jeton part avec le joueur');

  room.removePlayer('b');
  assert.equal(room.players.length, 0);
  room.assignHostIfNeeded();
});
