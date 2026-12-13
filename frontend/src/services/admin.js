import { API_BASE } from '@/config';

// Même origine que le reste de l'app : nginx (ou Vite en dev) relaie /admin/ vers le backend.
const BASE_URL = API_BASE;

async function request(path, options = {}) {
  const url = `${BASE_URL}${path}`;
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers,
  });

  if (!response.ok) {
    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch (err) {
      payload = { error: text };
    }
    const error = new Error(payload?.error || response.statusText || 'Erreur réseau');
    Object.assign(error, { status: response.status, data: payload });
    throw error;
  }

  return response.json();
}

export async function loginAdmin(password) {
  return request('/admin/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function logoutAdmin() {
  return request('/admin/logout', { method: 'POST' });
}

export async function fetchAdminRooms() {
  return request('/admin/rooms');
}

export async function fetchAdminRoom(roomId) {
  return request(`/admin/rooms/${encodeURIComponent(roomId)}`);
}

export async function renameAdminPlayer(roomId, playerId, name) {
  return request(`/admin/rooms/${encodeURIComponent(roomId)}/players/${encodeURIComponent(playerId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
}

export async function kickAdminPlayer(roomId, playerId) {
  return request(`/admin/rooms/${encodeURIComponent(roomId)}/players/${encodeURIComponent(playerId)}/kick`, {
    method: 'POST',
  });
}

export async function deleteAdminRoom(roomId) {
  return request(`/admin/rooms/${encodeURIComponent(roomId)}`, {
    method: 'DELETE',
  });
}
