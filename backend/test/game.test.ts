import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'net';
import axios from 'axios';
import { io, roomManager, server } from '../src/server';
import { Room } from '../src/Room';
import { Player } from '../src/Player';
import { cleanTitle, primaryArtist, trackKey } from '../src/utils';
import { Client, closeAll } from './socketClient';

const PREVIEW = 'https://cdnt-preview.dzcdn.net/test.mp3';
const PREVIEW_BY_ID = 'https://cdnt-preview.dzcdn.net/par-id.mp3';
const requested = new Set<string>();

// Deezer simulé (lent, pour que deux next_round se chevauchent) : aucun appel réseau réel.
axios.defaults.adapter = async (config) => {
  await new Promise((r) => setTimeout(r, 50));
  requested.add(String(config.url));
  if (String(config.url).startsWith('https://api.deezer.com/track/')) {
    return { data: { preview: PREVIEW_BY_ID, album: {} }, status: 200, statusText: 'OK', headers: {}, config };
  }
  return {
    data: { data: [{ preview: PREVIEW, artist: { name: 'Artiste' }, album: { cover_medium: 'https://cdn-images.dzcdn.net/c.jpg' } }] },
    status: 200, statusText: 'OK', headers: {}, config,
  };
};

let url = '';
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket.io/?EIO=4&transport=websocket`;
});
after(() => {
  closeAll();
  io.close();
  server.close();
});
const connect = () => Client.connect(url);

const tracks = (prefix: string, count = 3) =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, provider: 'spotify', name: `Titre ${prefix}${i}`, artists: 'Artiste', previewUrl: 'http://169.254.169.254/' }));

async function roomWithTwoPlayers() {
  const host = await connect();
  const guest = await connect();
  host.emit('create_room', { roomName: 'Salon', playerName: 'Hôte' });
  const { roomId, code } = await host.next('room_joined');
  guest.emit('join_room', { roomCode: code, playerName: 'Invité' });
  await guest.next('room_joined');
  return { host, guest, roomId, code, room: roomManager.getRoomById(roomId)! };
}

test('store_tracks invalide refusé, URL du client ignorée', async () => {
  const { host, guest, room } = await roomWithTwoPlayers();
  host.emit('store_tracks', 'pas un objet');
  assert.match((await host.next('room_error')).message, /invalide/);
  host.emit('store_tracks', { tracks: tracks('a'), jellyfin: { serverUrl: 'http://169.254.169.254', token: '../x' } });
  assert.match((await host.next('room_error')).message, /invalide/);

  host.emit('store_tracks', { tracks: tracks('a') });
  guest.emit('store_tracks', { tracks: tracks('b') });
  await new Promise((r) => setTimeout(r, 50));
  host.emit('start_game');
  const question = await host.next('new_question');
  assert.equal(question.track.preview_url, PREVIEW, 'extrait issu de la recherche serveur, jamais du client');
  assert.ok(!('previewUrl' in room.playerTracks[host.id][0]));
});

test('id Deezer (Last.fm) : extrait par api.deezer.com/track/{id}, pochette du client gardée', async () => {
  const { host, guest } = await roomWithTwoPlayers();
  const cover = 'https://i.scdn.co/image/pochette';
  const withId = (p: string) => tracks(p).map((t) => ({ ...t, provider: 'lastfm', deezerId: '42', imageUrl: cover }));
  host.emit('store_tracks', { tracks: withId('c') });
  guest.emit('store_tracks', { tracks: withId('d') });
  await new Promise((r) => setTimeout(r, 50));
  host.emit('start_game');
  const question = await host.next('new_question');
  assert.equal(question.track.preview_url, PREVIEW_BY_ID);
  assert.equal(question.track.image, cover, 'Deezer sans pochette : celle du client (hôte autorisé)');
  assert.ok(requested.has('https://api.deezer.com/track/42'));
});

test('points calculés par le serveur, réponse tardive refusée', () => {
  const room = new Room('room-test', 'Test', 'p1');
  room.players.push({ id: 'p1', name: 'A', score: 0, isHost: true } as any);
  room.currentQuestion = { track: { id: 't', provider: 'spotify', name: 'n', artists: 'a' }, playerId: 'p2', ownerIds: ['p2'], mediaKey: null };
  room.roundStartedAtMs = 1000;
  room.roundEndsAtMs = 11000;
  assert.throws(() => room.submitAnswer('p1', 'p2', 11000), /Manche terminée/);
  // 3 s sur 10 : 1000 - 900 × 0,3 = 730 (le barème suit la durée de la manche, pas les millisecondes).
  assert.deepEqual(room.submitAnswer('p1', 'p2', 4000), { correct: true, correctPlayerId: 'p2', correctPlayerIds: ['p2'] });
  assert.equal(room.players[0].score, 730);
  assert.throws(() => room.submitAnswer('p1', 'p2', 4100), /invalide/, 'une seule réponse par manche');
});

test('réponse : points envoyés par le client ignorés ; double next_round = une seule manche', async () => {
  const { host, guest, room } = await roomWithTwoPlayers();
  host.emit('store_tracks', { tracks: tracks('c') });
  guest.emit('store_tracks', { tracks: tracks('d') });
  await new Promise((r) => setTimeout(r, 50));
  host.emit('start_game');
  await host.next('new_question');
  await guest.next('new_question');

  const answer = room.currentQuestion!.playerId;
  host.emit('answer', { playerId: answer, points: 999999 });
  guest.emit('answer', { playerId: answer, points: 999999 });
  await host.next('answer_result');
  await guest.next('answer_result');
  for (const p of room.players) assert.ok(p.score >= 100 && p.score <= 1000, `score ${p.score}`);

  host.emit('next_round');
  host.emit('next_round');
  const q2 = await host.next('new_question');
  assert.equal(q2.round, 2);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(host.count('new_question'), 0, 'pas de deuxième manche');
  assert.equal(room.currentRound, 2);
});

test('plus de morceaux : la partie se termine', async () => {
  const { host, guest, room } = await roomWithTwoPlayers();
  host.emit('store_tracks', { tracks: tracks('e').slice(0, 1) });
  await new Promise((r) => setTimeout(r, 50));
  host.emit('start_game');
  await host.next('new_question');
  room.roundEndsAtMs = Date.now() - 1; // temps écoulé
  host.emit('next_round');
  const over = await guest.next('game_over');
  assert.equal(over.players.length, 2);
  assert.equal(room.status, 'waiting');
});

test('changer de salon quitte l\'ancien (pas de joueur fantôme)', async () => {
  const { host, guest, roomId, code } = await roomWithTwoPlayers();
  guest.emit('join_room', { roomCode: code, playerName: 'Invité' });
  assert.match((await guest.next('room_error')).message, /déjà/);

  guest.emit('create_room', { roomName: 'Autre', playerName: 'Invité' });
  const other = await guest.next('room_joined');
  assert.notEqual(other.roomId, roomId);
  assert.deepEqual(roomManager.getRoomById(roomId)!.players.map((p) => p.id), [host.id]);

  host.emit('create_room', { roomName: 'Encore', playerName: 'Hôte' });
  await host.next('room_joined');
  assert.equal(roomManager.getRoomById(roomId), null, 'salon vide supprimé');
  const owned = roomManager.getAllRooms().filter((r) => r.players.some((p) => p.id === host.id));
  assert.equal(owned.length, 1);
});

test('platformConnected : suivi temps réel via update_players et conservation après game_over', async () => {
  const { host, guest, code, room } = await roomWithTwoPlayers();

  // 1. Après create_room + join_room : platformConnected === false pour hôte et invité
  await host.next('update_players'); // état initial à 1 joueur (create_room)
  const hostInitial = await host.next('update_players');
  const guestInitial = await guest.next('update_players');
  assert.equal(hostInitial.length, 2);
  assert.equal(guestInitial.length, 2);
  assert.equal(hostInitial.every((p: any) => p.platformConnected === false), true);
  assert.equal(guestInitial.every((p: any) => p.platformConnected === false), true);

  // 2. store_tracks invalide ne passe pas platformConnected à true
  host.emit('store_tracks', { tracks: [] });
  assert.match((await host.next('room_error')).message, /invalide/);
  assert.equal(room.players.find((p) => p.id === host.id)?.platformConnected, false);

  // 3. store_tracks valide par l'hôte -> update_players reçu par tous
  host.emit('store_tracks', { tracks: tracks('p').slice(0, 1) });
  const afterHostHostView = await host.next('update_players');
  const afterHostGuestView = await guest.next('update_players');
  for (const list of [afterHostHostView, afterHostGuestView]) {
    assert.equal(list.find((p: any) => p.id === host.id)?.platformConnected, true);
    assert.equal(list.find((p: any) => p.id === guest.id)?.platformConnected, false);
  }

  // 4. Un 3e joueur rejoint et voit l'hôte connecté et les autres non connectés
  const third = await connect();
  third.emit('join_room', { roomCode: code, playerName: 'Trois' });
  await third.next('room_joined');
  await host.next('update_players');
  await guest.next('update_players');
  const thirdView = await third.next('update_players');
  assert.equal(thirdView.find((p: any) => p.id === host.id)?.platformConnected, true);
  assert.equal(thirdView.find((p: any) => p.id === guest.id)?.platformConnected, false);
  assert.equal(thirdView.find((p: any) => p.id === third.id)?.platformConnected, false);

  // 5. store_tracks valide par l'invité -> platformConnected === true
  guest.emit('store_tracks', { tracks: tracks('q').slice(0, 1) });
  const afterGuestHostView = await host.next('update_players');
  await guest.next('update_players');
  await third.next('update_players');
  assert.equal(afterGuestHostView.find((p: any) => p.id === host.id)?.platformConnected, true);
  assert.equal(afterGuestHostView.find((p: any) => p.id === guest.id)?.platformConnected, true);
  assert.equal(afterGuestHostView.find((p: any) => p.id === third.id)?.platformConnected, false);

  // 6. Après fin de partie (game_over), platformConnected reste conservé pour les joueurs connectés
  host.emit('update_settings', { maxRounds: 2 });
  host.emit('start_game');
  await host.next('new_question');
  room.roundEndsAtMs = Date.now() - 1;
  host.emit('next_round');
  await host.next('new_question');
  room.roundEndsAtMs = Date.now() - 1;
  host.emit('next_round');
  await host.next('game_over');

  assert.equal(room.status, 'waiting');
  assert.equal(room.players.find((p) => p.id === host.id)?.platformConnected, true);
  assert.equal(room.players.find((p) => p.id === guest.id)?.platformConnected, true);
  assert.equal(room.players.find((p) => p.id === third.id)?.platformConnected, false);
});

test('selectionCounts remis à zéro entre deux parties : un nouveau joueur n\'est pas choisi en boucle', async () => {
  const { host, guest, code, room } = await roomWithTwoPlayers();
  await host.next('update_players');
  await host.next('update_players');
  await guest.next('update_players');

  host.emit('store_tracks', { tracks: tracks('g1a', 6) });
  await host.next('update_players');
  await guest.next('update_players');
  guest.emit('store_tracks', { tracks: tracks('g1b', 6) });
  await host.next('update_players');
  await guest.next('update_players');

  host.emit('update_settings', { maxRounds: 4 });
  host.emit('start_game');
  for (let i = 0; i < 4; i++) {
    await host.next('new_question');
    room.roundEndsAtMs = Date.now() - 1;
    host.emit('next_round');
  }
  await host.next('game_over');

  assert.equal(room.selectionCounts[host.id], 2);
  assert.equal(room.selectionCounts[guest.id], 2);

  const latecomer = await connect();
  latecomer.emit('join_room', { roomCode: code, playerName: 'Nouveau' });
  await latecomer.next('room_joined');
  await latecomer.next('update_players');

  latecomer.emit('store_tracks', { tracks: tracks('g2c', 6) });
  await latecomer.next('update_players');

  host.emit('update_settings', { maxRounds: 3 });
  host.emit('start_game');
  const pickedPlayers: string[] = [];
  for (let i = 0; i < 3; i++) {
    await host.next('new_question');
    pickedPlayers.push(room.currentQuestion!.playerId);
    room.roundEndsAtMs = Date.now() - 1;
    host.emit('next_round');
  }
  await host.next('game_over');

  assert.deepEqual([...pickedPlayers].sort(), [host.id, guest.id, latecomer.id].sort());
  assert.deepEqual(room.selectionCounts, {
    [host.id]: 1,
    [guest.id]: 1,
    [latecomer.id]: 1,
  });
});

test('même morceau chez deux joueurs : désigner l\'un ou l\'autre est juste, et il ne revient pas', async () => {
  const room = new Room('room-own', 'Test', 'a');
  for (const id of ['a', 'b', 'c']) room.players.push(new Player(id, id));
  room.storeTracks('a', [{ id: 'sp1', provider: 'spotify', name: 'Hey Jude - Remastered 2015', artists: 'The Beatles' }]);
  room.storeTracks('b', [{ id: 'lastfm-9', provider: 'lastfm', name: 'Hey Jude', artists: 'The Beatles' }]);
  room.storeTracks('c', [{ id: 'yt1', provider: 'youtube', name: 'Autre chose', artists: 'Quelqu\'un' }]);
  room.selectionCounts = { a: 0, b: 5, c: 5 }; // force le choix du morceau de « a »

  const result = await room.selectNextQuestion();
  room.currentQuestion = result!.selected;
  assert.deepEqual([...room.currentQuestion.ownerIds].sort(), ['a', 'b']);
  room.roundStartedAtMs = Date.now();
  room.roundEndsAtMs = Date.now() + 10_000;
  assert.equal(room.submitAnswer('c', 'b', Date.now()).correct, true, 'b a aussi ce morceau');
  assert.equal(room.submitAnswer('a', 'c', Date.now()).correct, false);

  room.selectionCounts = { a: 5, b: 0, c: 5 };
  const next = await room.selectNextQuestion();
  assert.notEqual(next!.selected.playerId, 'b', 'Hey Jude déjà joué : b n\'a plus de morceau inédit');
});

test('nettoyage des titres pour Deezer : ni vide, ni tronqué au premier tiret', () => {
  assert.equal(cleanTitle("(I Can't Get No) Satisfaction"), 'Satisfaction');
  assert.equal(cleanTitle('Hi-Fi'), 'Hi-Fi');
  assert.equal(cleanTitle('Song - Radio Edit'), 'Song');
  assert.equal(cleanTitle('(Intro)'), '(Intro)');
  assert.equal(primaryArtist('Jay-Z'), 'Jay-Z');
  assert.equal(primaryArtist('Daft Punk feat. Pharrell'), 'Daft Punk');
  assert.equal(primaryArtist('A, B & C'), 'A');
  assert.equal(trackKey('Hey Jude - Remastered', 'The Beatles'), trackKey('Hey Jude', 'The Beatles'));
});
