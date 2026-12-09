/**
 * One-button input (GDD §3, §11.7): pointerdown on the canvas, Space / ArrowUp / W.
 * Presses are queued with a timestamp; the game consumes them per tick (at most one hop).
 */

export class Input {
  private queue: number[] = [];
  /** Called on every press (the game uses it for audio unlock and non-sim states). */
  onPress: ((t: number) => void) | null = null;
  enabled = true;

  constructor(target: HTMLElement) {
    const press = (t: number) => {
      if (!this.enabled) return;
      this.queue.push(t);
      this.onPress?.(t);
    };
    target.addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        press(performance.now());
      },
      { passive: false },
    );
    window.addEventListener('keydown', (e) => {
      if (e.code !== 'Space' && e.code !== 'ArrowUp' && e.code !== 'KeyW') return;
      // Let focused buttons handle Space themselves (keyboard navigation of the menus).
      if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      if (e.repeat) return;
      press(performance.now());
    });
    for (const ev of ['contextmenu', 'selectstart', 'dblclick', 'gesturestart'] as const) {
      target.addEventListener(ev, (e) => e.preventDefault());
    }
  }

  /** True if any press happened at or before `t` (and removes them all: one hop per tick). */
  consumeUpTo(t: number): boolean {
    let n = 0;
    while (n < this.queue.length && this.queue[n] <= t) n++;
    if (n === 0) return false;
    this.queue.splice(0, n);
    return true;
  }

  clear(): void {
    this.queue.length = 0;
  }
}
