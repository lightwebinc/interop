// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

export const historicalSynthesisSource = 'c338a93c97ffebeeef318e679ff82b7dbf309dd5'
export const dependencyFiles = ['package.json', 'package-lock.json']
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function dependencyCache(root, files) {
  const identity = hash(JSON.stringify(files.map(hash)))
  return path.join(root, 'out/frozen-synthesis', `${process.platform}-${process.arch}-node${process.versions.node}`, identity)
}

export function resolveFrozenSynthesisDependencyRoot(root, frozenSynthesis) {
  const files = dependencyFiles.map(name => fs.readFileSync(path.join(frozenSynthesis, name)))
  if (dependencyFiles.every((name, index) => {
    const current = path.join(root, 'synthesis', name)
    return fs.existsSync(current) && fs.readFileSync(current).equals(files[index])
  })) return root
  const cached = dependencyCache(root, files)
  assert.ok(fs.existsSync(cached), 'Install the frozen dependencies before replay with node scripts/frozen-synthesis.mjs and the archived source revision')
  return cached
}

/** Verify npm's installed lock and on-disk package versions before reuse.
 * Platform-inapplicable optional packages may be absent; required packages may not. */
export function verifyFrozenSynthesisDependencies(root, frozenSynthesis) {
  for (const name of dependencyFiles) assert.equal(hash(fs.readFileSync(path.join(root, 'synthesis', name))), hash(fs.readFileSync(path.join(frozenSynthesis, name))), `Install exact frozen synthesis dependencies: ${name}`)
  const modules = fs.realpathSync(path.join(root, 'synthesis/node_modules')); assert.ok(fs.statSync(modules).isDirectory())
  const expected = JSON.parse(fs.readFileSync(path.join(frozenSynthesis, 'package-lock.json')))
  const bytes = fs.readFileSync(path.join(modules, '.package-lock.json')), installed = JSON.parse(bytes)
  assert.equal(expected.lockfileVersion, 3); assert.equal(installed.lockfileVersion, 3)
  assert.ok(installed.packages && Object.keys(installed.packages).length > 0)
  for (const [name, actual] of Object.entries(installed.packages)) {
    assert.ok(name.startsWith('node_modules/') && !name.split('/').some(part => !part || part === '.' || part === '..'))
    const locked = expected.packages[name]; assert.ok(locked && !locked.link, `Unpinned installed dependency: ${name}`)
    for (const field of ['version', 'resolved', 'integrity', 'dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta']) assert.deepEqual(actual[field], locked[field], `Installed dependency metadata differs: ${name} ${field}`)
    const directory = path.join(modules, name.slice('node_modules/'.length)); assert.ok(fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink())
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'package.json'))).version, locked.version, `Installed dependency version differs: ${name}`)
  }
  for (const [name, locked] of Object.entries(expected.packages)) if (name && !locked.optional) assert.ok(installed.packages[name], `Required installed dependency is missing: ${name}`)
  return { modules, installedLockSha256: hash(bytes), installedPackages: Object.keys(installed.packages).length }
}
export function linkFrozenSynthesisDependencies(root, frozenSynthesis, dependencyRoot = resolveFrozenSynthesisDependencyRoot(root, frozenSynthesis)) {
  const dependencies = verifyFrozenSynthesisDependencies(dependencyRoot, frozenSynthesis)
  fs.symlinkSync(dependencies.modules, path.join(frozenSynthesis, 'node_modules'), 'dir')
  return dependencies
}

function prepareFrozenSynthesis(root, source) {
  assert.match(source, /^[a-f0-9]{40}$/)
  const files = dependencyFiles.map(name => execFileSync('git', ['--no-replace-objects', 'show', `${source}:synthesis/${name}`], {
    cwd: root, timeout: 30000, maxBuffer: 4 * 1024 * 1024
  }))
  const destination = dependencyCache(root, files)
  if (!fs.existsSync(destination)) {
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.install-'))
    try {
      const synthesis = path.join(staging, 'synthesis')
      fs.mkdirSync(synthesis)
      for (const [index, name] of dependencyFiles.entries()) fs.writeFileSync(path.join(synthesis, name), files[index])
      execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: synthesis, stdio: 'inherit', timeout: 180000 })
      verifyFrozenSynthesisDependencies(staging, synthesis)
      try { fs.renameSync(staging, destination) }
      catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !fs.existsSync(destination)) throw error }
    } finally { fs.rmSync(staging, { recursive: true, force: true }) }
  }
  for (const [index, name] of dependencyFiles.entries())
    assert.deepEqual(fs.readFileSync(path.join(destination, 'synthesis', name)), files[index], `Cached frozen synthesis input differs: ${name}`)
  const { installedLockSha256, installedPackages } = verifyFrozenSynthesisDependencies(destination, path.join(destination, 'synthesis'))
  return { source, dependencyRoot: destination, lockSha256: hash(files[1]), installedLockSha256, installedPackages }
}

if (import.meta.main) {
  assert.ok(process.argv.length <= 3, 'Usage: node scripts/frozen-synthesis.mjs [FROZEN_SOURCE_COMMIT]')
  console.log(JSON.stringify(prepareFrozenSynthesis(path.resolve(import.meta.dirname, '..'), process.argv[2] ?? historicalSynthesisSource), null, 2))
}
