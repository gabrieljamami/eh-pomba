/**
 * Maps the local clock (performance.now) to the room server's clock (Date.now on the server)
 * from ping round trips, keeping the sample with the shortest round trip (least jitter).
 */
export class ServerClock {
  /** serverMs − localMs. Until the first pong, assume the local wall clock is right. */
  offset = Date.now() - performance.now();
  private bestRtt = Infinity;

  get synced(): boolean {
    return this.bestRtt < Infinity;
  }

  /** t0/t1: local send and receive times; serverNow: the server's time in between. */
  sample(t0: number, serverNow: number, t1: number): void {
    const rtt = t1 - t0;
    if (rtt < 0 || rtt >= this.bestRtt) return;
    this.bestRtt = rtt;
    this.offset = serverNow - (t0 + t1) / 2;
  }

  toLocal(serverMs: number): number {
    return serverMs - this.offset;
  }

  toServer(localMs: number): number {
    return localMs + this.offset;
  }
}
