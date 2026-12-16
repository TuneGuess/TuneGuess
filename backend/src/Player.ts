export class Player {
  /** false pendant le délai de grâce qui suit une déconnexion : le joueur garde sa place et son score. */
  public connected = true;

  constructor(
    public readonly id: string,
    public name: string,
    public score: number = 0,
    public isHost: boolean = false,
    public platformConnected: boolean = false
  ) {}

  /** Ce que voient les autres joueurs. */
  public toPublic() {
    return {
      id: this.id,
      name: this.name,
      score: this.score,
      isHost: this.isHost,
      platformConnected: this.platformConnected,
      connected: this.connected,
    };
  }
}
