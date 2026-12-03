import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Non-fatal postinstall helper: when installed globally (`npm install -g toklens`),
// copies all bundled Agent Skills (`skills/*`) into `~/.agents/skills/` and updates
// any existing coding-agent skill directories on the machine.
function main() {
  if (process.env.TOKLENS_SKIP_SKILL_INSTALL === '1') return;
  if (process.env.CI === 'true' || process.env.CI === '1') return;

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const pkgRoot = path.resolve(__dirname, '..');

  // Skip ephemeral npx cache runs and non-global local dependency installs
  if (pkgRoot.includes('_npx')) return;
  const isGlobal = process.env.npm_config_global === 'true';
  if (!isGlobal) return;

  const skillsRoot = path.join(pkgRoot, 'skills');
  if (!fs.existsSync(skillsRoot)) return;

  const skillNames = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsRoot, d.name, 'SKILL.md')))
    .map((d) => d.name);

  if (skillNames.length === 0) return;

  const home = os.homedir();
  const candidates = [
    { dir: path.join(home, '.agents', 'skills'), alwaysCreate: true },
    { dir: path.join(home, '.claude', 'skills'), alwaysCreate: false },
    { dir: path.join(home, '.gemini', 'config', 'skills'), alwaysCreate: false },
    { dir: path.join(home, '.codex', 'skills'), alwaysCreate: false },
  ];

  const installedNames = new Set();
  for (const skillName of skillNames) {
    const srcSkillDir = path.join(skillsRoot, skillName);
    for (const c of candidates) {
      if (!c.alwaysCreate && !fs.existsSync(c.dir)) continue;
      const dest = path.join(c.dir, skillName);
      try {
        // Do not overwrite a user-managed symlink (e.g. local dev checkout symlink)
        if (fs.existsSync(dest) && fs.lstatSync(dest).isSymbolicLink()) continue;
        fs.mkdirSync(c.dir, { recursive: true });
        fs.cpSync(srcSkillDir, dest, { recursive: true, force: true });
        installedNames.add(skillName);
      } catch {
        // Never break npm install on permission errors
      }
    }
  }

  if (installedNames.size > 0) {
    console.log(
      `[toklens] Installed bundled Agent Skills (${Array.from(installedNames).join(', ')}) -> ${path.join(home, '.agents', 'skills')}`,
    );
  }
}

try {
  main();
} catch {
  // Always fail-silent in postinstall
}
