/** Input-log replay (GDD §11.8 rule 4): same seed + presses → same score. */
import { CONFIG_VERSION, INVULN_TICKS } from '../config';
import { createWorld, respawn, step, type RunConfig, type WorldState } from './world';

export interface InputLog extends RunConfig {
  configVersion: number;
  /** The tick numbers (1-based, as WorldState.tick after the step) on which a hop was applied. */
  presses: number[];
  /** Solo extra lives: the ticks of the deaths a life undid (the player respawned there, `respawn`). */
  respawns?: number[];
}

export function replay(log: InputLog, maxTicks = 60 * 60 * 30): WorldState {
  if (log.configVersion !== CONFIG_VERSION) throw new Error(`Replay needs config v${log.configVersion}`);
  const s = createWorld({ seed: log.seed, assist: log.assist, easyStart: log.easyStart });
  let k = 0;
  let r = 0;
  const respawns = log.respawns ?? [];
  while (s.tick < maxTicks) {
    if (!s.alive) {
      if (r < respawns.length && respawns[r] === s.tick) {
        r++;
        respawn(s, INVULN_TICKS);
      } else break;
    }
    const next = s.tick + 1;
    const hop = k < log.presses.length && log.presses[k] === next;
    if (hop) k++;
    step(s, hop);
  }
  return s;
}
