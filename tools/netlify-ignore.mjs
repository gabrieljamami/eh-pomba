// Netlify's `ignore` command (netlify.toml): skips the site build when a push changes nothing that
// players download, since each production deploy costs credits. Exit 0 = skip, 1 = build.
//
// Nothing to deploy: the room server (server/ and the root wrangler.toml, deployed by Cloudflare),
// docs, tests, tools, agent files, and the source art the build leaves out of the site (the same
// rule as `unpublishedSources` in vite.config.ts, which tests/deploy.test.ts keeps in step).
// Everything else builds, and so does anything this script cannot work out: a first build, a
// retry of the same commit, or a git error.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const NO_DEPLOY_DIRS = ['server/', 'docs/', 'tests/', 'tools/', '.agents/', 'assets/pixel-adventure/logo/'];
const NO_DEPLOY_FILES = ['CLAUDE.md', 'README.md', 'skills-lock.json', 'wrangler.toml', '.gitignore'];
/** One folder per custom character or NPC (vite.config.ts's CUSTOM_ART): source art plus its generated `game/`. */
const CUSTOM_ART = ['assets/pixel-adventure/Main Characters/custom characters/', 'assets/pixel-adventure/NPCs/'];

/** The sky picture's source (`background.skySource`), repo-relative, if the index names one. */
function skySource() {
  try {
    const index = JSON.parse(fs.readFileSync('assets/assets.json', 'utf8'));
    const p = index.images?.background?.skySource?.path;
    return p ? `assets/${p}` : null;
  } catch {
    return null;
  }
}

/** Whether a changed file (repo-relative, `/` separators) reaches players, so needs a deploy. */
export function needsDeploy(file, sky = skySource()) {
  if (NO_DEPLOY_FILES.includes(file) || NO_DEPLOY_DIRS.some((d) => file.startsWith(d))) return false;
  if (file === sky) return false;
  const root = CUSTOM_ART.find((r) => file.startsWith(r));
  if (root) {
    // <root>/<name>/game/... is the generated frames; everything else there is source.
    const parts = file.slice(root.length).split('/');
    return parts.length < 3 ? parts.length < 2 : parts[1] === 'game';
  }
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const base = process.env.CACHED_COMMIT_REF, head = process.env.COMMIT_REF;
  if (!base || !head || base === head) {
    console.log('netlify-ignore: no earlier build to compare with: building');
    process.exit(1);
  }
  let files;
  try {
    files = execFileSync('git', ['diff', '--name-only', '-z', base, head], { encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch (e) {
    console.log(`netlify-ignore: git diff failed (${e.message.split('\n')[0]}): building`);
    process.exit(1);
  }
  const deploy = files.filter((f) => needsDeploy(f));
  if (deploy.length) {
    console.log(`netlify-ignore: ${deploy.length} of ${files.length} changed files reach players (e.g. ${deploy[0]}): building`);
    process.exit(1);
  }
  console.log(`netlify-ignore: none of the ${files.length} changed files reach players: skipping the build`);
  process.exit(0);
}
