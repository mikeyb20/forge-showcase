#!/usr/bin/env node
// Root postinstall: apply patches/ with patch-package, but only for packages that are installed.
// A web-only install (scripts/hosting/deploy.sh installs just frontend + SDK workspaces) has no
// phone packages, and plain `patch-package` would print an error for each patch it can't apply.
import { existsSync, mkdtempSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const patchDir = join(root, 'patches');
if (!existsSync(patchDir)) process.exit(0);

// patch-package file names: name+version.patch, scoped @scope+name+version.patch.
function packageOf(file) {
  const parts = file.replace(/\.patch$/, '').split('+');
  parts.pop();
  return parts.join('/');
}

const files = readdirSync(patchDir).filter((f) => f.endsWith('.patch'));
const present = files.filter((f) => existsSync(join(root, 'node_modules', packageOf(f), 'package.json')));
const skipped = files.length - present.length;
if (present.length === 0) {
  if (skipped) console.log(`apply-patches: ${skipped} patch(es) skipped, packages not installed`);
  process.exit(0);
}

let dir = patchDir;
let tmp = null;
if (skipped) {
  tmp = mkdtempSync(join(tmpdir(), 'forge-patches-'));
  for (const f of present) copyFileSync(join(patchDir, f), join(tmp, f));
  dir = tmp;
}
const bin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'patch-package.cmd' : 'patch-package');
const res = spawnSync(bin, ['--error-on-fail', '--patch-dir', relative(root, dir)], { stdio: 'inherit' });
if (tmp) rmSync(tmp, { recursive: true, force: true });
if (skipped) console.log(`apply-patches: ${skipped} patch(es) skipped, packages not installed`);
process.exit(res.status ?? 1);
