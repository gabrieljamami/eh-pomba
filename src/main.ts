/** Boot: load the asset index and textures, then run the game loop (GDD §11.1). */
import './style.css';
import { Assets } from './assets/loader';
import { createSound } from './audio/sound.js';
import { Game } from './fsm';
import { Input } from './input';
import { BitmapFont } from './render/font';
import { Draw2D } from './render/sprites';
import { Stage } from './render/stage';
import { SaveStore } from './save';
import { pt } from './strings';

async function boot(): Promise<void> {
  const bar = document.querySelector<HTMLDivElement>('#boot > div')!;
  const label = document.getElementById('boot-label')!;
  // "CARREGANDO..." only if loading takes more than 1 s.
  const slow = setTimeout(() => {
    label.textContent = pt.loading;
    label.hidden = false;
  }, 1000);

  const assets = await Assets.load('./assets.json');
  const r = assets.roles;
  const keys = [
    r.sky,
    r.dove,
    r.doveFar,
    r.obstacleTileset,
    r.playerSpawn,
    'traps.saw.on',
    'traps.platforms.chain',
    ...r.particles,
    ...BitmapFont.keys(assets),
    ...['play', 'previous', 'next', 'settings', 'volume', 'close', 'restart', 'back'].map((b) => `${r.buttons}.${b}`),
    ...r.characters.flatMap((c) => assets.characterKeys(c)),
    // NPCs (none at the moment): only the standing pose, the one frame a scene draws them in.
    ...(r.npcs ?? []).map((n) => n.anims.idle.key),
  ];
  await assets.preload(keys, (done, total) => {
    bar.style.width = `${(done / total) * 100}%`;
  });
  clearTimeout(slow);
  document.getElementById('boot')!.remove();
  label.remove();

  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const stage = new Stage(canvas);
  const draw = new Draw2D();
  stage.scene.add(draw.group);
  const drawHd = new Draw2D();
  stage.hdScene.add(drawHd.group);
  const input = new Input(canvas);
  const sound = createSound();
  const save = new SaveStore();
  const game = new Game(stage, draw, drawHd, assets, input, sound, save);

  const loop = (now: number) => {
    game.frame(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  if (import.meta.env.DEV || game.debug) (window as unknown as { __game: Game }).__game = game;
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot().catch((err) => {
  console.error(err);
  const label = document.getElementById('boot-label');
  if (label) {
    label.hidden = false;
    label.textContent = String(err);
  }
});
