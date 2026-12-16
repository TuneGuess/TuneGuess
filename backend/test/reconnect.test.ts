import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import axios from 'axios';
import { io, roomManager, server } from '../src/server';
import { Client, closeAll } from './socketClient';

// Deezer simulé : aucun appel réseau réel.
axios.defaults.adapter = async (config) => ({
  data: { data: [{ preview: 'https://cdnt-preview.dzcdn.net/t.mp3', artist: { name: 'Artiste' }, album: {} }] },
  status: 200, statusText: 'OK', headers: {}, config,
});

let base = '';
let url = '';
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  url = `ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`;
});
after(() => {
  closeAll();
  io.close();
  server.close();
});

const tracks = (prefix: string) =>
  Array.from({ length: 3 }, (_, i) => ({ id: `${prefix}${i}`, provider: 'spotify', name: `Titre ${prefix}${i}`, artists: 'Artiste' }));

async function playingRoom() {
  const host = await Client.connect(url);
  const guest = await Client.connect(url);
  host.emit('create_room', { roomName: 'Salon', playerName: 'Hôte' });
  const joined = await host.next('room_joined');
  guest.emit('join_room', { roomCode: joined.code, playerName: 'Invité' });
  const guestJoined = await guest.next('room_joined');
  const room = roomManager.getRoomById(joined.roomId)!;
  host.emit('store_tracks', { tracks: tracks('h') });
  guest.emit('store_tracks', { tracks: tracks('g') });
  await new Promise((r) => setTimeout(r, 50));
  host.emit('start_game');
  const question = await guest.next('new_question');
  return { host, guest, room, question, guestToken: guestJoined.sessionToken as string };
}

test('fin de manche : la réponse est diffusée à tous, et seulement une fois la manche finie', async () => {
  const { host, guest, room } = await playingRoom();
  const owner = room.currentQuestion!.playerId;
  while (guest.count('round_state') > 0) await guest.next('round_state'); // états déjà reçus
  host.emit('answer', { playerId: owner });
  await host.next('answer_result');
  const pending = await guest.next('round_state');
  assert.equal(pending.correctPlayerIds, null, 'pas de fuite tant que la manche continue');

  guest.emit('answer', { playerId: host.id });
  await guest.next('answer_result');
  await new Promise((r) => setTimeout(r, 100));
  let done = await host.next('round_state');
  while (host.count('round_state') > 0) done = await host.next('round_state'); // dernier état reçu
  assert.equal(done.canProceed, true);
  assert.deepEqual(done.correctPlayerIds, [owner]);
  assert.deepEqual(pending.answers, null, 'réponses des autres cachées pendant la manche');
  assert.deepEqual(pending.answeredIds, [host.id]);
  const byPlayer = Object.fromEntries(done.answers.map((x: any) => [x.playerId, x]));
  assert.equal(byPlayer[host.id].answerPlayerId, owner);
  assert.equal(byPlayer[host.id].correct, true);
  assert.ok(byPlayer[host.id].points >= 100 && byPlayer[host.id].points <= 1000);
  assert.equal(byPlayer[guest.id].answerPlayerId, host.id);
  host.ws.close();
  guest.ws.close();
});

test('coupure : le joueur garde sa place et son score, et reprend la manche en cours', async () => {
  const { host, guest, room, question, guestToken } = await playingRoom();
  const guestId = guest.id;
  room.players.find((p) => p.id === guestId)!.score = 500;

  guest.ws.close();
  await new Promise((r) => setTimeout(r, 100));
  const ghost = room.players.find((p) => p.id === guestId)!;
  assert.equal(ghost.connected, false, 'toujours dans le salon, marqué déconnecté');
  assert.equal(room.getRoundState(Date.now()).totalPlayers, 1, 'il ne bloque pas la manche');

  const back = await Client.connect(url);
  back.emit('rejoin_room', { roomId: room.id, sessionToken: 'mauvais' });
  await back.next('rejoin_failed');
  back.emit('rejoin_room', { roomId: room.id, sessionToken: guestToken });
  const again = await back.next('room_joined');
  assert.equal(again.playerId, guestId);
  assert.equal(again.rejoined, true);
  assert.deepEqual(await back.next('new_question'), question, 'la manche en cours est renvoyée');
  assert.equal(ghost.connected, true);
  assert.equal(ghost.score, 500);

  back.emit('answer', { playerId: room.currentQuestion!.playerId });
  assert.equal((await back.next('answer_result')).correct, true, 'les actions passent par le nouveau socket');
  host.ws.close();
  back.ws.close();
});

test('admin : le joueur exclu reçoit kicked, les autres room_closed à la suppression', async () => {
  process.env.ADMIN_PASSWORD = randomUUID();
  const auth = { Authorization: `Bearer ${process.env.ADMIN_PASSWORD}` };
  const { host, guest, room } = await playingRoom();

  const kick = await fetch(`${base}/admin/rooms/${room.id}/players/${guest.id}/kick`, { method: 'POST', headers: auth });
  assert.equal(kick.status, 200);
  assert.match((await guest.next('kicked')).message, /exclu/);
  assert.deepEqual(room.players.map((p) => p.id), [host.id]);

  const del = await fetch(`${base}/admin/rooms/${room.id}`, { method: 'DELETE', headers: auth });
  assert.equal(del.status, 200);
  assert.match((await host.next('room_closed')).message, /fermé/);
  assert.equal(roomManager.getRoomById(room.id), null);
  delete process.env.ADMIN_PASSWORD;
});
