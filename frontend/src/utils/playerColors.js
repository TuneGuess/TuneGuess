// Une couleur par joueur, dans l'ordre d'arrivée dans le salon (10 joueurs au plus).
export const PLAYER_COLORS = [
  '#7388E9', '#C6A8F2', '#7DD3C8', '#F5D07A', '#B7CBF4',
  '#E9A07A', '#9BE08F', '#D9C3A5', '#8FD0F0', '#E3B5D9',
];

export function colorAt(index) {
  return PLAYER_COLORS[((index % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length];
}

export function initialOf(name) {
  return (name || '?').trim().charAt(0).toUpperCase() || '?';
}
