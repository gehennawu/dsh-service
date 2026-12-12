// Shared fixture for the model workbench's modern write-scope guard.
//
// Production asks the *installed* Loader packages to classify upper layers:
// `profileContext` must expose absolute `dir` / `home` / `patchPath` /
// `installAnchor`, `patchPath` must be the profile patch file, and the home
// patch / command-line overlays are parsed from real files. Layer order is then
// read through the public `applyEntryPatches` index. There is no way to state
// the write target in the DTO, so fixtures must build the same files the guard
// reads.
//
// The helper owns one temp root per fixture and removes every created root on
// process exit, so a failed test never leaves a directory behind.

import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The running installation anchor; the same package pair the host resolves. */
export const INSTALL_ANCHOR = '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json'
export const PATCH_FILENAME = 'cordis.patch.yml'

const created = []
process.once('exit', () => {
  for (const root of created) {
    try { rmSync(root, { recursive: true, force: true }) } catch (_) { /* best effort */ }
  }
})

/**
 * Rich, order-insensitive handler for the installed Loader contract.
 *
 * @param {string} installAnchor - absolute `package.json` of the running DSH.
 * @returns {boolean} whether the write-scope guard can resolve its packages.
 */
export function scopeGuardAvailable(installAnchor = INSTALL_ANCHOR) {
  return existsSync(installAnchor)
}

/**
 * Patch objects are valid YAML scalars/maps and JSON is a YAML subset, so the
 * installed parser accepts a JSON document without a YAML writer dependency.
 *
 * @param {unknown[]} patches - loader patch entries, in application order.
 * @returns {string} file content.
 */
export function patchFileContent(patches) {
  return `${JSON.stringify(patches)}\n`
}

/**
 * Minimal Schemastery graph whose `providers` dictionary carries
 * `meta.volatile`. This is the shape the guard requires of the live owner's
 * `Config.toJSON()`; unrelated schema capabilities stay out of it.
 *
 * @returns {object} reference graph.
 */
export function volatileProviderSchema() {
  return {
    uid: 1,
    refs: {
      1: { type: 'object', dict: { providers: 2 } },
      2: { type: 'dict', inner: 3, meta: { volatile: true } },
      3: { type: 'object', dict: {} },
    },
  }
}

/**
 * Create a real profile/home/overlay layout for one fixture host.
 *
 * @param {object} [options] - layer contents.
 * @param {unknown[]} [options.home] - home patch rows (`$DSH_HOME/cordis.patch.yml`).
 * @param {unknown[][]} [options.overlays] - one row list per `--patch` overlay.
 * @param {unknown[]} [options.profile] - the profile's own patch rows.
 * @param {boolean} [options.symlinkProfilePatch] - make the profile patch a symlink (unwritable target).
 * @param {boolean} [options.malformedProfilePatch] - make the profile patch an invalid patch list.
 * @param {boolean} [options.homeInsideProfile] - collapse the home directory into the profile (unwritable target).
 * @returns {{profileContext: object, documentPath: string, root: string, dispose: () => void}} the fixture.
 */
export function createWriteScopeFixture({ home = [], overlays = [], profile = [], symlinkProfilePatch = false, malformedProfilePatch = false, homeInsideProfile = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dshsvc-write-scope-'))
  created.push(root)
  const profileDir = join(root, 'profiles', 'web')
  mkdirSync(profileDir, { recursive: true })
  const patchPath = join(profileDir, PATCH_FILENAME)
  // A profile manifest is required by the host's profile reader; the guard
  // itself only needs the paths, but keeping them loadable prevents fixtures
  // from modeling a layout the host would reject.
  writeFileSync(join(profileDir, 'package.json'), '{"name":"fixture-profile","private":true}\n')
  const homeDir = homeInsideProfile ? profileDir : root
  const homePath = join(homeDir, PATCH_FILENAME)
  if (symlinkProfilePatch) {
    // The guard refuses a target whose patch file is a symlink, exactly like
    // ConfigEditor avoids rewriting a file another tool manages.
    const real = join(root, 'managed-elsewhere.yml')
    writeFileSync(real, patchFileContent(profile))
    symlinkSync(real, patchPath)
  } else if (malformedProfilePatch) {
    // A present but unreadable profile patch must fail closed, not read as "no layer".
    writeFileSync(patchPath, '{}\n')
  } else if (profile.length > 0) {
    writeFileSync(patchPath, patchFileContent(profile))
  }
  writeFileSync(homePath, patchFileContent(home))
  const overlayPaths = overlays.map((rows, index) => {
    const file = join(root, `overlay-${index + 1}.yml`)
    writeFileSync(file, patchFileContent(rows))
    return file
  })
  const fixture = {
    root,
    documentPath: patchPath,
    homePath,
    overlayPaths,
    profileContext: { dir: profileDir, home: homeDir, patchPath, installAnchor: INSTALL_ANCHOR, overlayPaths },
    /** Replace the home layer while a captured access object is still alive. */
    writeHome: (rows) => { writeFileSync(homePath, patchFileContent(rows)) },
    /** Replace one command-line overlay file after the fixture was built. */
    writeOverlay: (index, rows) => {
      const file = overlayPaths[index]
      if (file === undefined) throw new Error(`no overlay ${index}`)
      writeFileSync(file, patchFileContent(rows))
    },
    dispose: () => {
      const index = created.indexOf(root)
      if (index !== -1) created.splice(index, 1)
      try { rmSync(root, { recursive: true, force: true }) } catch (_) { /* best effort */ }
    },
  }
  return fixture
}
