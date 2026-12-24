import {readFile, realpath, mkdir, readdir, stat, open, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
import {DEFAULT_REPO, MAJOR_UPDATE_CONSENT, displayVersion, fullVersion, atomicText, compatibilityError, fetchLimited, installArchive, installationPristine, localServerRefused, majorUpdate, outside, sandboxed, thisCommand, verifyInstalledHealth} from '../scripts/install.mjs';
import {answersAt, readRuntime, processOwnership, sameProject, setAsideRecord, terminalCommand} from './runtime.mjs';
import {isInside} from './paths.mjs';
import {refreshProjectArtifacts, tinkaHistoryNotice, claudeNotice} from './project.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
export const CHECK_RETRY_INTERVAL = CHECK_INTERVAL;
export const SNOOZE_INTERVAL = 24 * 60 * 60 * 1000;
export const VERSION_URL = 'https://tinka.metal-sole.com/version.txt';
const checkTimeout = 1800;
const checkLockStaleMs = 30000;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const stableVersion = value => typeof value === 'string' && stable.test(value) && value.split('.').every(part => Number.isSafeInteger(Number(part)));
const json = file => readFile(file, 'utf8').then(JSON.parse);
async function optional(file) { try { return await json(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

// Portable app/config pairs store update cache in ignored tinka/local/updates.json.
// Manual layouts keep state beside their explicit config, uniquely named for it.
export async function updateContext(config, app = appRoot) {
  app = await realpath(app);
  const directory = path.dirname(app);
  let projectRoot = null, project = null;
  if (path.basename(app) === 'app' && config.configPath === path.join(directory, 'local/config.json')) {
    const candidate = await optional(path.join(directory, 'project.json'));
    const root = path.dirname(directory);
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate) && (candidate.schemaVersion === undefined || candidate.schemaVersion === 1) && typeof candidate.boards === 'string' && candidate.boards.trim() && !path.isAbsolute(candidate.boards) && !candidate.boards.includes('\0') && !candidate.boards.includes('\\') && !/^[A-Za-z]:/.test(candidate.boards) && !candidate.boards.split('/').includes('..')) {
      const boards = await realpath(path.resolve(root, candidate.boards)).catch(() => null);
      if (boards === config.boardsRoot && isInside(root, boards) && !isInside(directory, boards) && !isInside(boards, directory)) {
        projectRoot = root;
        project = candidate;
      }
    }
  }
  const statePath = projectRoot ? path.join(directory, 'local/updates.json') : `${config.configPath}.updates.json`;
  return {app, projectRoot, repo: project?.repo || DEFAULT_REPO, statePath};
}

// Dedicated non-blocking check lock beside updates.json. The lock file itself is
// never unlinked and is completely separate from .app.operation-lock.
export function checkLockPath(context) {
  return path.basename(context.statePath) === 'updates.json'
    ? path.join(path.dirname(context.statePath), '.update-check.lock')
    : `${context.statePath}.check.lock`;
}

const activeInProcessCheckLocks = new Set();

async function withCheckGate(gatePath, fn) {
  const deadline = Date.now() + 1500;
  const token = randomUUID();
  for (;;) {
    try { await mkdir(gatePath); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = await optional(path.join(gatePath, 'owner.json')).catch(() => null);
      if (owner && Number.isSafeInteger(owner.pid) && !processAlive(owner.pid)) {
        await rm(gatePath, {recursive: true, force: true});
        continue;
      }
      if (Date.now() >= deadline) return {busy: true};
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  try {
    await writeFile(path.join(gatePath, 'owner.json'), JSON.stringify({pid: process.pid, token}), {flag: 'wx'}).catch(() => {});
    return await fn();
  } finally {
    await rm(gatePath, {recursive: true, force: true});
  }
}

export async function withUpdateCheckLock(context, action, {waitMs = 0} = {}) {
  const lockFile = checkLockPath(context);
  const gatePath = `${lockFile}.gate`;
  await mkdir(path.dirname(lockFile), {recursive: true});
  const handle = await open(lockFile, 'a');
  await handle.close();
  const deadline = Date.now() + waitMs;
  const token = randomUUID();
  for (;;) {
    if (!activeInProcessCheckLocks.has(lockFile)) {
      const claim = await withCheckGate(gatePath, async () => {
        if (activeInProcessCheckLocks.has(lockFile)) return {acquired: false};
        const current = await optional(lockFile).catch(() => null);
        const now = Date.now();
        if (current?.active && Number.isSafeInteger(current.pid) && processAlive(current.pid) && Number.isFinite(current.at) && now - current.at < checkLockStaleMs) {
          return {acquired: false};
        }
        activeInProcessCheckLocks.add(lockFile);
        await atomicText(lockFile, `${JSON.stringify({active: true, pid: process.pid, token, at: now})}\n`);
        return {acquired: true};
      });
      if (claim?.acquired) {
        try {
          return {acquired: true, value: await action()};
        } finally {
          activeInProcessCheckLocks.delete(lockFile);
          await withCheckGate(gatePath, async () => {
            const current = await optional(lockFile).catch(() => null);
            if (!current || current.token === token) {
              await atomicText(lockFile, `${JSON.stringify({active: false, pid: process.pid, releasedAt: Date.now()})}\n`);
            }
          }).catch(() => {});
        }
      }
    }
    if (Date.now() >= deadline) return {acquired: false};
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

export async function loadUpdateState(context, config) {
  const state = await optional(context.statePath);
  if (state && (state.schemaVersion !== 1 || state.configPath !== config.configPath || state.appPath !== context.app || !['notify', 'auto', 'off'].includes(state.policy))) throw new Error(`Update state needs review: ${context.statePath}`);
  return state || {schemaVersion: 1, configPath: config.configPath, appPath: context.app, policy: 'notify'};
}
async function save(context, state) {
  await mkdir(path.dirname(context.statePath), {recursive: true});
  await atomicText(context.statePath, `${JSON.stringify(state, null, 2)}\n`);
}
export function newer(a, b) {
  if (!stableVersion(a) || !stableVersion(b)) return false;
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if (left[i] !== right[i]) return left[i] > right[i]; }
  return false;
}
function releaseRepo(repo) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.split('/').some(value => ['.', '..'].includes(value))) throw new Error('Invalid release repository.');
  return repo;
}
// Preserve authenticated custom repositories and cached API-backed downloads.
// First-party announcement requests never use these authorization headers.
function releaseHeaders(url, accept) {
  return {'Accept': accept, 'User-Agent': 'tinka-updater', ...(new URL(url).origin === 'https://api.github.com' && process.env.GITHUB_TOKEN ? {Authorization: `Bearer ${process.env.GITHUB_TOKEN}`} : {})};
}
function apiAssetURL(asset, repo) {
  const url = new URL(asset?.url);
  if (url.origin !== 'https://api.github.com' || url.username || url.password || !url.pathname.toLowerCase().startsWith(`/repos/${repo.toLowerCase()}/releases/assets/`) || !/^\d+$/.test(url.pathname.split('/').at(-1))) throw new Error('Unexpected release asset URL.');
  return url.href;
}
async function customLatest(repo, currentVersion) {
  const endpoint = `https://api.github.com/repos/${repo}/releases/latest`, deadline = Date.now() + checkTimeout;
  const get = (url, limit, accept) => fetchLimited(url, releaseHeaders(url, accept), limit, Math.max(1, deadline - Date.now()));
  const release = JSON.parse((await get(endpoint, 1024 * 1024, 'application/vnd.github+json')).toString('utf8'));
  const version = String(release.tag_name || '').replace(/^v/, '');
  if (release.draft || release.prerelease || !stableVersion(version)) throw new Error('Latest release is not a stable supported version.');
  if (currentVersion && !newer(version, currentVersion)) return {version};
  const names = [`tinka-v${version}.zip`, `tinka-v${version}.zip.sha256`, `tinka-v${version}.compatibility.json`];
  const assets = names.map(name => release.assets?.find(asset => asset.name === name));
  if (assets.some(asset => !asset)) return {version, review: 'Release lacks machine-readable compatibility; review the release and use the standalone installer.'};
  try {
    const compatibility = JSON.parse((await get(apiAssetURL(assets[2], repo), 16384, 'application/octet-stream')).toString('utf8'));
    return {version, compatibility, zipName: names[0], zipURL: apiAssetURL(assets[0], repo), checksumURL: apiAssetURL(assets[1], repo)};
  } catch { return {version, review: 'Tinka found this version, but its installation details are unavailable. Try checking again before updating.'}; }
}
// The fallback asks the public release page where latest points, without using
// GitHub's API or downloading its HTML. Only this repository's stable tag counts.
export async function redirectLatest(repo) {
  releaseRepo(repo);
  const prefix = `/${repo}/releases/tag/v`, deadline = Date.now() + checkTimeout;
  let url = `https://github.com/${repo}/releases/latest`;
  for (let redirects = 0; redirects < 4; redirects++) {
    const response = await fetch(url, {method: 'HEAD', redirect: 'manual', headers: {'User-Agent': 'tinka-updater'}, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now()))});
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error('GitHub latest-release redirect is unavailable.');
    const location = response.headers.get('location');
    if (!location) throw new Error('GitHub latest-release redirect has no destination.');
    const target = new URL(location, url);
    if (target.protocol !== 'https:' || target.hostname !== 'github.com' || target.port || target.username || target.password || target.search || target.hash) throw new Error('Unexpected latest-release redirect.');
    if (target.pathname.toLowerCase().startsWith(prefix.toLowerCase())) {
      const version = target.pathname.slice(prefix.length);
      if (!stableVersion(version)) throw new Error('Latest release is not a stable supported version.');
      return version;
    }
    if (target.pathname.toLowerCase() !== `/${repo}/releases/latest`.toLowerCase()) throw new Error('Unexpected latest-release redirect.');
    url = target.href;
  }
  throw new Error('Too many latest-release redirects.');
}
export async function publishedLatest(repo, currentVersion) {
  releaseRepo(repo);
  if (repo.toLowerCase() !== DEFAULT_REPO.toLowerCase()) return customLatest(repo, currentVersion);
  let version;
  {
    try {
      version = (await fetchLimited(VERSION_URL, {'Accept': 'text/plain', 'User-Agent': 'tinka-updater'}, 128, checkTimeout)).toString('utf8').trim();
      if (!stableVersion(version)) throw new Error('Version file has no stable supported version.');
    } catch { version = await redirectLatest(repo); }
  }
  if (currentVersion && !newer(version, currentVersion)) return {version};
  // Resolve once. Every subsequent read/download is bound to this immutable tag,
  // so a newer publication cannot mix its metadata with an older package.
  const zipName = `tinka-v${version}.zip`, base = `https://github.com/${repo}/releases/download/v${version}/`;
  try {
    const compatibility = JSON.parse((await fetchLimited(`${base}tinka-v${version}.compatibility.json`, {'Accept': 'application/json', 'User-Agent': 'tinka-updater'}, 16384, checkTimeout)).toString('utf8'));
    return {version, compatibility, zipName, zipURL: `${base}${zipName}`, checksumURL: `${base}${zipName}.sha256`};
  } catch {
    // Knowing a version is available does not depend on installation metadata
    // being reachable. Keep the announcement and offer review, never install.
    return {version, review: 'Tinka found this version, but its installation details are unavailable. Try checking again before updating.'};
  }
}
export function releaseFeed(env = process.env) {
  const folder = env.TINKA_UPDATE_FEED;
  if (!folder) return null;
  if (!path.isAbsolute(folder)) throw new Error('TINKA_UPDATE_FEED must be an absolute folder.');
  return folder;
}
async function feedFile(folder, name, limit) {
  const file = path.join(folder, name);
  if ((await stat(file)).size > limit) throw new Error(`Release feed file is too large: ${name}`);
  return readFile(file);
}
export async function feedLatest(folder, currentVersion) {
  const versions = (await readdir(folder)).map(name => /^tinka-v(\d+\.\d+\.\d+)\.compatibility\.json$/.exec(name)?.[1]).filter(stableVersion);
  const version = versions.reduce((best, value) => !best || newer(value, best) ? value : best, null);
  if (!version) throw new Error('The release feed has no Tinka release.');
  if (currentVersion && !newer(version, currentVersion)) return {version};
  const names = [`tinka-v${version}.zip`, `tinka-v${version}.zip.sha256`, `tinka-v${version}.compatibility.json`];
  const present = await Promise.all(names.slice(0, 2).map(name => stat(path.join(folder, name)).then(() => true, () => false)));
  if (!present.every(Boolean)) return {version, review: 'Release lacks its package or checksum; review the release and use the standalone installer.'};
  const compatibility = JSON.parse((await feedFile(folder, names[2], 16384)).toString('utf8'));
  return {version, compatibility, zipName: names[0], feed: true};
}
export function latestRelease(repo, currentVersion) {
  const folder = releaseFeed();
  return folder ? feedLatest(folder, currentVersion) : publishedLatest(repo, currentVersion);
}
async function download(release) {
  const folder = release.feed ? releaseFeed() : null;
  if (release.feed && !folder) throw new Error('This release came from a local release feed that is no longer set (TINKA_UPDATE_FEED).');
  const [zipBytes, sidecar] = await Promise.all(folder ? [
    feedFile(folder, release.zipName, 100 * 1024 * 1024),
    feedFile(folder, `${release.zipName}.sha256`, 1024)
  ] : [
    fetchLimited(release.zipURL, releaseHeaders(release.zipURL, 'application/octet-stream'), 100 * 1024 * 1024, 25000),
    fetchLimited(release.checksumURL, releaseHeaders(release.checksumURL, 'application/octet-stream'), 1024, 25000)
  ]);
  const digest = createHash('sha256').update(zipBytes).digest('hex');
  if (release.compatibility.archiveSha256 !== digest) throw new Error('Compatibility asset does not match the downloaded package.');
  const {archiveSha256, ...embedded} = release.compatibility;
  return {zipBytes, checksumText: sidecar.toString('utf8'), zipName: release.zipName, compatibility: embedded};
}
export async function workspaceSchema(config) {
  return (await optional(path.join(config.workspaceRoot, 'workspace.json')))?.schemaVersion ?? 1;
}
function shellQuote(value) { return `'${value.replaceAll("'", "'\"'\"'")}'`; }
function commands(context, config) {
  return `node ${shellQuote(path.join(context.app, 'cli.mjs'))} update --config ${shellQuote(config.configPath)}`;
}
function bootstrap(context, config) {
  return `Automatic updates need an unmodified installation with a file baseline. Run ${commands(context, config)} once (or ${context.projectRoot ? 'node tinka/setup.mjs' : `node /absolute/tinka-install.mjs --install-dir ${shellQuote(context.app)} --config ${shellQuote(config.configPath)}`}) to refresh this installation.`;
}
export {displayVersion};
function majorNotice(context, config, state, reason = '') {
  const command = commands(context, config);
  const install = reason ? `\nReview the release notes before installing: https://github.com/${context.repo}/releases/tag/v${state.latest.version}` : `\nUpdate now: ${command}`;
  return `Tinka ${displayVersion(state.latest.version)} is available (${displayVersion(config.version)} -> ${displayVersion(state.latest.version)}). ${MAJOR_UPDATE_CONSENT}${reason ? ` ${reason}` : ''}${install}\nLater (24h): ${command} later\nNotify: ${command} policy notify\nOff: ${command} policy off`;
}
function notice(context, config, state, reason = '') {
  if (majorUpdate(config.version, state.latest.version)) return majorNotice(context, config, state, reason);
  const command = commands(context, config);
  return `Tinka ${displayVersion(state.latest.version)} is available (${displayVersion(config.version)} -> ${displayVersion(state.latest.version)}).${reason ? ` ${reason}` : ''}\nUpdate now: ${command}\nLater (24h): ${command} later\nAlways install compatible updates: ${command} policy auto\nNotify: ${command} policy notify\nOff: ${command} policy off`;
}

// Each start of a validated portable project refreshes its project.json (stripping
// any legacy version pin), setup.mjs, TINKA.md markers and AGENTS.md markers.
export async function refreshStartInstructions(config, app = appRoot) {
  try {
    const {projectRoot} = await updateContext(config, app);
    return projectRoot ? (await refreshProjectArtifacts(projectRoot)).notice : '';
  } catch (error) { return `Warning: Tinka could not refresh AGENTS.md: ${error.message}`; }
}

// `start` says it once, and again only if it was fixed and came back.
export async function startClaudeNotice(config, app = appRoot) {
  try {
    const {projectRoot, statePath} = await updateContext(config, app);
    if (!projectRoot) return '';
    const mark = path.join(path.dirname(statePath), 'claude-notice'), said = await readFile(mark, 'utf8').catch(() => '');
    const message = await claudeNotice(projectRoot);
    if (message !== said) await atomicText(mark, message);
    return message === said ? '' : message;
  } catch { return ''; }
}

// The running Tinka, or null. Only `start` passes `say`, which gets the lines for the person when
// a left-over record was cleared; the others only read, and leave the record for start to clear.
export async function runningInstance(config, app = appRoot, say = null) {
  const prior = await readRuntime(config);
  if (!prior) return null;
  let alive = false;
  try { process.kill(prior.pid, 0); alive = true; } catch (error) { if (error.code !== 'ESRCH') alive = true; }
  if (!alive) return null;
  const ownership = prior.state === 'ready' ? await processOwnership(prior, config) : 'starting';
  if (ownership !== 'ours' && await sandboxed()) {
    // It did not prove itself. Ask who answers there: a Tinka from before 1.24 cannot prove more, and
    // another project's Tinka may hold the port. A refused request (EPERM) means it could not be asked.
    const seen = await answersAt(prior);
    const safe = 'No process was changed; the boards are safe and the board tools still work.';
    const again = outside(thisCommand(), process.argv[2] === 'start' ? undefined : 'May I ask the running Tinka for this?');
    if (['EPERM', 'EACCES'].includes(seen.failed)) throw new Error(`Last known address, not checked just now: ${prior.url}\nGive the person that line as it is. This sandbox does not allow the check. ${safe} To make sure: ${again}`);
    if (sameProject(seen, config)) throw new Error(`This project's Tinka answers on ${prior.url}\nGive this address to the person. This sandbox does not allow confirming which process it is. ${safe} To finish this command: ${again}`);
    throw new Error(`${seen.failed === 'ECONNREFUSED' ? "This project's Tinka is not running: nothing answers at its last address." : "Nothing at its last address could be confirmed as this project's Tinka, so it is probably not running."} ${safe} ${outside(terminalCommand(config))}`);
  }
  if (ownership !== 'ours') { const lines = await setAsideRecord(prior, config, say ? 'start' : 'read'); say?.(lines); return null; }
  const record = await verifyInstalledHealth(app, config.configPath, config.version);
  return record;
}

export function updateCheckTiming(state, now = Date.now()) {
  const lastAttemptAt = Number.isFinite(state?.lastAttemptAt) ? state.lastAttemptAt
    : Number.isFinite(state?.checkedAt) ? state.checkedAt : null;
  const lastSuccessfulCheckAt = Number.isFinite(state?.lastSuccessfulCheckAt) ? state.lastSuccessfulCheckAt
    : lastAttemptAt !== null && state?.latest && !state?.checkError ? lastAttemptAt : null;
  const checkFailed = !!state?.checkError;
  return {
    lastAttemptAt,
    checkedAt: lastAttemptAt,
    lastSuccessfulCheckAt,
    nextCheckAt: lastAttemptAt === null ? now : lastAttemptAt + CHECK_INTERVAL,
    checkFailed
  };
}

export async function checkForUpdates(config, {context, now = Date.now(), fetchLatest = latestRelease, downloadRelease = download, install = installArchive, lockToken, explicit = false, force = false, running = false} = {}) {
  context ||= await updateContext(config);
  let state = await loadUpdateState(context, config);
  if (!explicit && !force && state.policy === 'off') return {message: '', replaced: false};
  const timing = updateCheckTiming(state, now);
  if (explicit || force || !Number.isFinite(timing.nextCheckAt) || now >= timing.nextCheckAt) {
    const locked = await withUpdateCheckLock(context, async () => {
      const current = await loadUpdateState(context, config);
      const currentTiming = updateCheckTiming(current, now);
      if (!explicit && !force && Number.isFinite(currentTiming.nextCheckAt) && now < currentTiming.nextCheckAt) {
        return current;
      }
      if (currentTiming.lastSuccessfulCheckAt !== null) current.lastSuccessfulCheckAt = currentTiming.lastSuccessfulCheckAt;
      current.lastAttemptAt = now;
      current.checkedAt = now;
      delete current.checkError;
      // Persist attempt timestamp atomically before network I/O so offline/403/interrupted
      // attempts also consume the 24h automatic window while retaining any prior offer.
      await save(context, current);
      try {
        const latest = await fetchLatest(context.repo, config.version);
        if (!stableVersion(latest?.version)) throw new Error('Latest release has no stable supported version.');
        current.latest = latest.review && current.latest?.version === latest.version && current.latest.compatibility ? current.latest : latest;
        current.lastSuccessfulCheckAt = now;
      } catch {
        current.checkError = 'Latest release check unavailable.';
      }
      await save(context, current);
      return current;
    }, {waitMs: explicit ? 3000 : 0});
    state = locked.acquired ? locked.value : await loadUpdateState(context, config);
  }
  const release = state.latest;
  if (!explicit && !force && state.policy === 'auto' && state.baselineNotifiedVersion !== config.version && !await installationPristine(context.app)) {
    state.baselineNotifiedVersion = config.version; await save(context, state);
    return {message: bootstrap(context, config), replaced: false};
  }
  if (!release || !newer(release.version, config.version)) {
    if (force) {
      return {
        message: state.checkError
          ? `${state.checkError}\nUpdate command: ${commands(context, config)}`
          : `Tinka ${displayVersion(config.version)} -> ${displayVersion(release?.version || config.version)} (up to date).\nUpdate command: ${commands(context, config)}`,
        replaced: false
      };
    }
    if (explicit) {
      return {
        message: state.checkError
          ? `${state.checkError}\nUpdate command: ${commands(context, config)}`
          : `Tinka ${displayVersion(config.version)} -> ${displayVersion(release?.version || config.version)} (up to date).`,
        replaced: false
      };
    }
    return {message: '', replaced: false};
  }
  const reason = release.review || compatibilityError(release.compatibility, {fromVersion: config.version, toVersion: release.version, workspaceSchema: await workspaceSchema(config), allowMajor: true});
  const crossesMajor = majorUpdate(config.version, release.version);
  // Explicit user/CLI action installs latest directly; only silent background auto pauses on major updates.
  const consented = explicit || !crossesMajor;
  const snoozed = Number.isFinite(state.snoozeUntil) && now < state.snoozeUntil;
  const attempted = state.attemptedVersion === release.version;
  const wantsInstall = explicit || (!force && state.policy === 'auto' && !running && !attempted && !snoozed);
  if (wantsInstall && !reason && consented) {
    if (!explicit && !await installationPristine(context.app)) return notify(bootstrap(context, config));
    const tried = state.attemptedVersion;
    state.attemptedVersion = release.version;
    await save(context, state);
    try {
      const source = await downloadRelease(release);
      const result = await install({...source, installDir: context.app, configPath: config.configPath, compatibility: source.compatibility, fromVersion: config.version, allowMajor: crossesMajor, requirePristine: !explicit, lockToken});
      state.installedVersion = result.version; delete state.installError;
      await save(context, state);
      return {message: `${result.cleared || ''}Updated Tinka ${displayVersion(config.version)} -> ${displayVersion(result.version)}.${result.backup ? ` Backup: ${result.backup}.` : ''}${result.service?.portChange ? ` Old port ${result.service.portChange.from} was in use; new port ${result.service.portChange.to} saved. No other process was changed. Use ${result.service.url}` : ''}`, replaced: true};
    } catch (error) {
      // Refused by a sandbox is not tried: the next start outside it still installs.
      if (error.outside || await localServerRefused()) state.attemptedVersion = tried;
      else state.installError = error.message;
      await save(context, state);
      return {message: `Tinka update failed. ${error.message}${error.outside ? '' : `\nRetry explicitly: ${commands(context, config)}`}`, replaced: false};
    }
  }
  if (explicit || force) return {message: notice(context, config, state, reason), replaced: false};
  if (crossesMajor) return notify(reason);
  return notify(reason || (state.policy === 'auto' && running ? 'Automatic install deferred until the next stopped start.' : attempted && state.installError ? 'Previous install failed; use update to retry after review.' : ''));
  async function notify(reasonText) {
    if (snoozed) return {message: '', replaced: false};
    if (state.notifiedVersion === release.version && !Number.isFinite(state.snoozeUntil)) return {message: '', replaced: false};
    state.notifiedVersion = release.version; delete state.snoozeUntil;
    await save(context, state);
    return {message: notice(context, config, state, reasonText), replaced: false};
  }
}

export async function updateCommand(config, action = 'now', value, options = {}) {
  const context = options.context || await updateContext(config);
  if (options.major && action !== 'now') throw new Error('--major goes with update [now].');
  if (options.to !== undefined) {
    const normalizedTo = fullVersion(options.to);
    if (action !== 'now' || !stable.test(normalizedTo || '')) throw new Error('--to X.Y (or X.Y.Z) goes with update [now].');
    options = {...options, to: normalizedTo};
  }
  if (['now', 'check', 'refresh'].includes(action)) {
    const result = await checkForUpdates(config, {...options, context, ...(action !== 'now' ? {running: true} : {}), explicit: action === 'now', force: action === 'check'});
    // An explicit update also mentions old app history left outside TINKA.md's markers,
    // and a CLAUDE.md that hides Tinka's instructions (both read only).
    const extra = action === 'now' && context.projectRoot ? await Promise.all([tinkaHistoryNotice, claudeNotice].map(check => check(context.projectRoot).catch(() => ''))) : [];
    return extra.some(Boolean) ? {...result, message: [result.message, ...extra].filter(Boolean).join('\n')} : result;
  }
  const state = await loadUpdateState(context, config);
  if (action === 'policy') {
    if (!['notify', 'auto', 'off'].includes(value)) throw new Error('Choose update policy notify, auto or off.');
    state.policy = value;
  } else if (action === 'later') {
    state.snoozeUntil = (Number.isFinite(options.now) ? options.now : Date.now()) + SNOOZE_INTERVAL;
  } else if (action !== 'status') {
    throw new Error('Use update [now]|check|refresh|later|status|policy notify|auto|off.');
  }
  if (action !== 'status') await save(context, state);
  const hasNewer = state.latest && newer(state.latest.version, config.version);
  const versionSummary = hasNewer
    ? `${displayVersion(config.version)} -> ${displayVersion(state.latest.version)}`
    : `${displayVersion(config.version)} (current)`;
  const available = hasNewer ? `\n${notice(context, config, state)}` : '';
  return {
    message: `Tinka ${versionSummary} · policy: ${state.policy}.${Number.isFinite(state.snoozeUntil) ? ` Snoozed until ${new Date(state.snoozeUntil).toISOString()}.` : ''} Update command: ${commands(context, config)}. Local state: ${context.statePath}${available}`,
    replaced: false
  };
}
