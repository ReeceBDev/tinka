import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {test, before, after} from 'node:test';
import {mkdtemp, realpath, mkdir, readFile, writeFile, rm, cp} from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFile, spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {buildRelease} from '../scripts/package.mjs';
import {installArchive, main as installMain, installationPristine, compatibilityError, withAppLock, operationLockPath, MAJOR_UPDATE_CONSENT} from '../scripts/install.mjs';
import {checkForUpdates, CHECK_INTERVAL, updateContext, loadUpdateState, updateCommand, publishedLatest} from '../lib/updates.mjs';
import {stopManaged, readRuntime} from '../lib/runtime.mjs';
import {loadConfig} from '../lib/config.mjs';
const exec = promisify(execFile);
const json = file => readFile(file, 'utf8').then(JSON.parse);
const node = process.execPath;
let root, release, archive, embedded, candidateVersion, priorVersion, shipped;
const sourceFiles = ['README.md','LICENSE','AGENTS.md','IMPLEMENTATION_CONTRACT.md','package.json','cli.mjs','server.mjs','public','lib','docs','examples','scripts','skill'];
async function variant(name, version, fromVersions) {
  const source = path.join(root, `${name}-source`);
  await mkdir(source);
  for (const file of sourceFiles) await cp(fileURLToPath(new URL(`../${file}`, import.meta.url)), path.join(source, file), {recursive: true});
  await writeFile(path.join(source, 'package.json'), JSON.stringify({...await json(path.join(source, 'package.json')), version}, null, 2));
  const metadata = {...shipped, version, fromVersions};
  await writeFile(path.join(source, 'lib/update-compatibility.json'), JSON.stringify(metadata, null, 2));
  const built = JSON.parse((await exec(node, [path.join(source, 'scripts/package.mjs'), '--out', path.join(root, `${name}-release`)])).stdout);
  return {release: built, embedded: metadata, archive: {zipBytes: await readFile(built.appZip), checksumText: await readFile(built.appChecksum, 'utf8'), zipName: path.basename(built.appZip)}};
}
before(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tinka-updates-')));
  shipped = await json(new URL('../lib/update-compatibility.json', import.meta.url));
  priorVersion = (await buildRelease({outDir: path.join(root, 'release')})).version;
  const [major, minor, patch] = priorVersion.split('.').map(Number);
  ({release, embedded, archive} = await variant('next', `${major}.${minor}.${patch + 1}`, [priorVersion]));
  candidateVersion = release.version;
});
after(() => rm(root, {recursive: true, force: true}));
async function fixture(t, portable = true) {
  const project = await realpath(await mkdtemp(path.join(root, 'project-')));
  const app = path.join(project, portable ? 'tinka/app' : '.tools/app');
  await installArchive({...archive, installDir: app});
  if (portable) await exec(node, [path.join(app, 'cli.mjs'), 'project', 'init', '--project', project, '--label', 'Fixture']);
  else await exec(node, [path.join(app, 'cli.mjs'), 'init', '--config', path.join(project, 'settings/a.json'), '--boards', path.join(project, 'boards'), '--label', 'Fixture']);
  const configPath = path.join(project, portable ? 'tinka/local/config.json' : 'settings/a.json');
  const config = {...await json(configPath), configPath, workspaceRoot: path.join(portable ? path.join(project, 'design/boards') : path.join(project, 'boards'), '.tinka'), version: priorVersion};
  const context = await updateContext(config, app);
  const packagePath = path.join(app, 'package.json');
  await writeFile(packagePath, JSON.stringify({...await json(packagePath), version: priorVersion}));
  const receiptPath = path.join(app, 'INSTALLATION.json');
  const receipt = await json(receiptPath); receipt.version = priorVersion;
  receipt.files['package.json'] = createHash('sha256').update(await readFile(packagePath)).digest('hex');
  await writeFile(receiptPath, JSON.stringify(receipt));
  t.after(async () => {
    await exec(node, [path.join(app, 'cli.mjs'), 'stop', '--config', configPath]).catch(() => {});
    await rm(project, {recursive: true, force: true});
  });
  return {project, app, config, context};
}
const latest = () => ({version: candidateVersion, compatibility: {...embedded, archiveSha256: createHash('sha256').update(archive.zipBytes).digest('hex')}});
const source = async () => ({...archive, compatibility: embedded});
async function policy(f, value) { await updateCommand(f.config, 'policy', value, {context: f.context}); }

test('throttled attempts include failures over rolling 24h; reminders occur once per release with explicit snooze', async t => {
  const f = await fixture(t); let calls = 0;
  const fetchLatest = async () => {calls++; return latest();};
  const check = now => checkForUpdates(f.config, {context: f.context, now, fetchLatest});
  assert.match((await check(1000)).message, /Update now:.*\nLater.*\nAlways install/);
  assert.equal((await check(1001)).message, ''); assert.equal(calls, 1);
  assert.equal((await check(1000 + CHECK_INTERVAL)).message, ''); assert.equal(calls, 2);
  await updateCommand(f.config, 'later', null, {context: f.context});
  const state = await json(f.context.statePath);
  assert.equal((await check(state.snoozeUntil - 1)).message, '');
  assert.match((await check(state.snoozeUntil)).message, /available/);
  await policy(f, 'off');
  await check(state.snoozeUntil + CHECK_INTERVAL * 2); assert.equal(calls, 3);
  await policy(f, 'notify');
  let failures = 0;
  const failTime = state.snoozeUntil + CHECK_INTERVAL * 3;
  const failing = now => checkForUpdates(f.config, {context: f.context, now, fetchLatest: async () => {failures++; throw new Error('offline');}});
  await failing(failTime);
  await failing(failTime + 2 * 60 * 1000);
  await failing(failTime + CHECK_INTERVAL - 1);
  assert.equal(failures, 1, 'Offline check consumes the full 24h automatic window rather than retrying after 2m');
  assert.equal((await json(f.context.statePath)).checkError, 'Latest release check unavailable.');
});

test('forced check and running refresh never install or suppress a later automatic update', async t => {
  const f = await fixture(t); await policy(f, 'auto'); let downloads = 0;
  for(const action of ['refresh','check'])await updateCommand(f.config, action, null, {context: f.context, fetchLatest: async () => latest(), downloadRelease: async () => {downloads++; return source();}});
  assert.equal(downloads, 0); assert.equal((await json(f.context.statePath)).attemptedVersion, undefined);
  const result = await withAppLock(f.app, lockToken => checkForUpdates(f.config, {context: f.context, fetchLatest: async () => latest(), downloadRelease: source, lockToken}));
  assert.equal(result.replaced, true);
});

test('the shipped compatibility file includes 1.11.0 in fromVersions for <= 1.11 bridge while 1.12+ checks schema and runtime without requiring fromVersions', () => {
  assert.equal(shipped.version, '1.26.0');
  assert.equal(shipped.migration, 'none');
  assert(shipped.fromVersions.includes('1.11.0'), '1.11.0 must remain in fromVersions so <= 1.11 updaters validate 1.26.0 cleanly');
  const from = shipped.fromVersions.at(-1);
  assert.equal(compatibilityError(shipped, {fromVersion: from, toVersion: priorVersion, nodeVersion: '22.0.0', platform: 'linux', allowMajor: true}), null);
  const options = {fromVersion: priorVersion, toVersion: candidateVersion, nodeVersion: '22.0.0', platform: 'linux'};
  assert.equal(compatibilityError(embedded, options), null);
  assert.equal(compatibilityError({...embedded, fromVersions: []}, options), null, '1.12+ does not reject when fromVersion is absent from fromVersions');
  for (const [metadata, override] of [
    [null, {}], [{...embedded, migration: 'apply'}, {}],
    [embedded, {toVersion: '1.0.0-rc.1'}], [embedded, {fromVersion: `${priorVersion}-beta`}],
    [embedded, {nodeVersion: '20.0.0'}], [embedded, {platform: 'win32'}], [embedded, {workspaceSchema: 3}],
    [{...embedded, schemas: {config: [], workspace: [1, 2]}}, {}], [{...embedded, runtime: {node: '*', platforms: ['linux']}}, {}],
    [{...embedded,schemas:{config:'1',workspace:'12'}},{}], [{...embedded,schemas:{config:[1,'2'],workspace:[1,2]}},{}],
    [{...embedded,runtime:{node:['>=22'],platforms:['linux']}},{}], [{...embedded,runtime:{node:'>=22',platforms:'linux'}},{}], [{...embedded,runtime:{node:'>=22',platforms:['linux',42]}},{}]
  ]) assert(compatibilityError(metadata, {...options, ...override}));
});

test('healthy automatic replacement keeps project.json pinless, preserves custom setup/TINKA.md prose, and leaves zero project.json Git churn', async t => {
  const f = await fixture(t);
  const configBefore = await readFile(f.config.configPath);
  const projectManifestPath = path.join(f.project, 'tinka/project.json');
  const manifestBefore = await readFile(projectManifestPath, 'utf8');
  assert.equal('version' in JSON.parse(manifestBefore), false);
  const guide = path.join(f.project, 'TINKA.md'), setup = path.join(f.project, 'tinka/setup.mjs');
  await writeFile(guide, '# Custom project instructions\n\nKeep these custom notes.\n'); await writeFile(setup, '// Custom setup\n');
  const notes = path.join(f.config.boardsRoot, 'private-notes.txt'); await writeFile(notes, 'Keep IDs and notes');
  await policy(f, 'auto');
  const result = await withAppLock(f.app, lockToken => checkForUpdates(f.config, {context: f.context, fetchLatest: async () => latest(), downloadRelease: source, lockToken}));
  assert(result.replaced);
  assert.doesNotMatch(result.message, /project\.json/);
  assert.equal(await readFile(projectManifestPath, 'utf8'), manifestBefore, 'Zero routine project.json churn on update');
  assert.equal((await json(path.join(f.app, 'package.json'))).version, candidateVersion);
  assert(await installationPristine(f.app)); assert.deepEqual(await readFile(f.config.configPath), configBefore);
  assert.equal(await readFile(notes, 'utf8'), 'Keep IDs and notes');
  assert((await readFile(guide, 'utf8')).startsWith('# Custom project instructions\n\nKeep these custom notes.\n'));
  assert.equal(await readFile(setup, 'utf8'), '// Custom setup\n');
  await assert.rejects(readFile(`${f.config.configPath}.pid.json`), {code: 'ENOENT'});
});

test('modified or legacy-receipt apps pause silent auto updates, while bare cli.mjs update and update now install latest and save backup', async t => {
  const f = await fixture(t); await policy(f, 'auto'); let downloads = 0;
  await writeFile(path.join(f.app, 'custom.txt'), 'local overlay'); assert.equal(await installationPristine(f.app), false);
  let result = await checkForUpdates(f.config, {context: f.context, fetchLatest: async () => latest(), downloadRelease: async () => {downloads++; return source();}});
  assert(result.message.includes('node tinka/setup.mjs') && !result.message.includes('--version')); assert.equal(downloads, 0);
  await assert.rejects(installArchive({...archive, installDir: f.app, configPath: f.config.configPath, requirePristine: true}), /modified or lacks/);

  // Explicit CLI `update` (with no subcommand!) installs latest directly even on non-pristine legacy installs, keeping a backup!
  const feedEnv = {...process.env, TINKA_UPDATE_FEED: path.dirname(release.appZip)};
  const bareOut = (await exec(node, [path.join(f.app, 'cli.mjs'), 'update', '--config', f.config.configPath], {env: feedEnv})).stdout;
  assert.match(bareOut, /Updated Tinka .* Backup:/);
  assert.equal((await json(path.join(f.app, 'package.json'))).version, candidateVersion);

  // `update status` remains read-only and prints current version, policy, and exact update command.
  const statusOut = (await exec(node, [path.join(f.app, 'cli.mjs'), 'update', 'status', '--config', f.config.configPath], {env: feedEnv})).stdout;
  assert.match(statusOut, /\(current\) · policy: auto/);
  assert.match(statusOut, /Update command: node .* update --config/);
});

test('already-running start checks offline once, returns verified existing URL and leaves process intact', async t => {
  const f = await fixture(t);
  const cli = path.join(f.app, 'cli.mjs');
  const first = await exec(node, [cli, 'start', '--config', f.config.configPath], {env:{...process.env,TINKA_SKIP_UPDATE:'1',TINKA_OPERATION_TOKEN:'stale-token'}});
  assert.match(first.stdout, /started on/);
  const before = await json(`${f.config.configPath}.pid.json`);
  const second = await exec(node, [cli, 'start', '--config', f.config.configPath]);
  assert.match(second.stdout, /already running on/);
  assert.deepEqual(await json(`${f.config.configPath}.pid.json`), before);
  const cached = await json(f.context.statePath);
  assert.match(cached.checkError, /unavailable/); assert.equal((await json(f.context.statePath)).checkedAt, cached.checkedAt);
  await writeFile(`${f.config.configPath}.pid.json`, JSON.stringify({...before, token: '00000000-0000-0000-0000-000000000000'}));
  await assert.rejects(exec(node, [cli, 'start', '--config', f.config.configPath]), error => error.stderr.startsWith(`This project's Tinka answers on ${before.url}\nGive this address to the person.`) && error.stderr.trim().endsWith(`\nkill ${before.pid}`) && !error.stderr.includes(before.token));
  process.kill(before.pid, 0);
  await writeFile(`${f.config.configPath}.pid.json`, JSON.stringify(before));
});

test('automatic updates defer running boards and failed downloads are not retried on later starts', async t => {
  const f = await fixture(t); await policy(f, 'auto'); let downloads = 0;
  const options = {context: f.context, fetchLatest: async () => latest(), downloadRelease: async () => {downloads++; throw new Error('fixture download failed');}};
  assert.match((await checkForUpdates(f.config, {...options, running: true})).message, /deferred/); assert.equal(downloads, 0);
  assert.match((await checkForUpdates(f.config, options)).message, /update failed/); assert.equal(downloads, 1);
  await checkForUpdates(f.config, options); assert.equal(downloads, 1);
  await checkForUpdates(f.config, {...options, explicit: true}); assert.equal(downloads, 2);
});

test('an update refused by a sandbox is not a tried one; a real failed install still is', async t => {
  const f = await fixture(t); await policy(f, 'auto');
  const state = () => json(f.context.statePath), listen = net.Server.prototype.listen;
  t.after(() => { net.Server.prototype.listen = listen; });
  const sandbox = refused => { net.Server.prototype.listen = refused ? function () { queueMicrotask(() => this.emit('error', Object.assign(new Error('listen EPERM'), {code: 'EPERM'}))); return this; } : listen; };
  const offline = async () => { throw new Error('fetch failed'); };
  const options = {context: f.context, fetchLatest: async () => latest(), downloadRelease: source};
  sandbox(true);
  assert.match((await checkForUpdates(f.config, options)).message, /is still in place.*outside the sandbox/);
  assert.match((await checkForUpdates(f.config, {...options, downloadRelease: offline})).message, /update failed/);
  await checkForUpdates(f.config, {...options, install: async () => { throw Object.assign(new Error('stop refused'), {outside: true}); }});
  assert.equal((await state()).attemptedVersion, undefined); assert.equal((await state()).installError, undefined);
  // Outside, the next start tries by itself. That real failure counts, and a later refusal keeps it.
  sandbox(false); let installs = 0;
  const failing = {...options, install: async () => { installs++; throw new Error('real failure'); }};
  await checkForUpdates(f.config, failing); await checkForUpdates(f.config, failing); assert.equal(installs, 1);
  sandbox(true); await checkForUpdates(f.config, {...options, explicit: true}); sandbox(false);
  await checkForUpdates(f.config, failing); assert.equal(installs, 1);
  assert.equal((await state()).attemptedVersion, candidateVersion); assert.equal((await state()).installError, 'real failure');
});

test('automatic install honors an explicit snooze; update now overrides it', async t => {
  const f=await fixture(t); await policy(f,'auto');
  await updateCommand(f.config,'later',null,{context:f.context});
  let downloads=0;
  const options={context:f.context,fetchLatest:async()=>latest(),downloadRelease:async()=>{downloads++;return source();},install:async()=>({version:candidateVersion})};
  await checkForUpdates(f.config,options); assert.equal(downloads,0);
  await checkForUpdates(f.config,{...options,explicit:true}); assert.equal(downloads,1);
});

test('start rejects a stale running workspace identity after external config changes',async t=>{
  const f=await fixture(t); const cli=path.join(f.app,'cli.mjs');
  await exec(node,[cli,'start','--config',f.config.configPath]);
  const original=await readFile(f.config.configPath);
  await writeFile(f.config.configPath,JSON.stringify({...await json(f.config.configPath),workspaceRoot:path.join(f.project,'different-metadata')}));
  try{await assert.rejects(exec(node,[cli,'start','--config',f.config.configPath]),/health identity/);}
  finally{await writeFile(f.config.configPath,original);}
});

test('per-app lock excludes replacement/start and reclaims only a provably dead owner', async t => {
  const f = await fixture(t); let enter;
  const entered = new Promise(resolve => {enter = resolve;}); let releaseLock;
  const holding = withAppLock(f.app, async () => {enter(); await new Promise(resolve => {releaseLock = resolve;});});
  await entered;
  await assert.rejects(withAppLock(f.app, async () => {}, {waitMs: 0}), /Another app operation/);
  releaseLock(); await holding;
  const lock = operationLockPath(f.app);
  await mkdir(lock); await writeFile(path.join(lock, 'owner.json'), JSON.stringify({pid: 2147483647, token: 'dead'}));
  assert.equal(await withAppLock(f.app, async () => 'recovered'), 'recovered');
  await mkdir(lock);
  await assert.rejects(withAppLock(f.app, async () => {}, {waitMs: 0}), /needs recovery/);
  await rm(lock, {recursive: true});
});

test('CLI waits for replacement lock before importing app implementation',async t=>{
  const f=await fixture(t); const implementation=path.join(f.app,'lib/cli.mjs');
  const original=await readFile(implementation); let pending;
  await withAppLock(f.app,async()=>{
    await writeFile(implementation,"throw new Error('half-written implementation must not load');");
    pending=exec(node,[path.join(f.app,'cli.mjs'),'start','--config',f.config.configPath]);
    await new Promise(resolve=>setTimeout(resolve,100));
    await writeFile(implementation,original);
  });
  assert.match((await pending).stdout,/started on/);
});

test('standalone bootstrap and installer use exactly the same cooperating lock',async()=>{
  const bootstrap=await readFile(new URL('../cli.mjs',import.meta.url),'utf8');
  const installer=await readFile(new URL('../scripts/install.mjs',import.meta.url),'utf8');
  const section=text=>text.slice(text.indexOf('function processAlive'),text.indexOf('export async function installationPristine')<0?text.indexOf('async function canonicalFuturePath'):text.indexOf('export async function installationPristine'));
  assert.equal(section(bootstrap),section(installer));
});

test('manual and dotfolder configs keep distinct state and no portable project root is inferred', async t => {
  const f = await fixture(t, false);
  const otherPath = path.join(path.dirname(f.config.configPath), 'b.json'); await writeFile(otherPath, JSON.stringify(f.config));
  const other = {...f.config, configPath: otherPath}; const otherContext = await updateContext(other, f.app);
  assert.equal(f.context.projectRoot, null); assert.equal('pinPath' in f.context, false);
  assert.notEqual(f.context.statePath, otherContext.statePath);
  await policy(f, 'off'); assert.equal((await loadUpdateState(otherContext, other)).policy, 'notify');
  const separate = await fixture(t); assert.equal((await loadUpdateState(separate.context, separate.config)).policy, 'notify');
});

test('package metadata mismatch rejects before touching app or project.json', async t => {
  const f = await fixture(t);
  const manifestPath = path.join(f.project, 'tinka/project.json');
  const manifestBefore = await readFile(manifestPath);
  await assert.rejects(installArchive({...archive, installDir: f.app, configPath: f.config.configPath, compatibility: {...embedded, migration: 'unknown'}, fromVersion: priorVersion}), /does not match/);
  assert.equal((await json(path.join(f.app, 'package.json'))).version, priorVersion);
  assert.deepEqual(await readFile(manifestPath), manifestBefore);
});

test('published metadata is data-only, current version uses one request, archive binding is enforced',async t=>{
  const f=await fixture(t); const originalFetch=globalThis.fetch; const calls=[]; let badDigest=true;
  globalThis.fetch=async(input,options)=>{
    const url=String(input); if(!url.startsWith('https://tinka.metal-sole.com/')&&!url.startsWith('https://github.com/'))return originalFetch(input,options);
    calls.push(url);
    if(url.endsWith('/version.txt'))return new Response(`${candidateVersion}\n`);
    if(url.endsWith(`/${archive.zipName}`))return new Response(archive.zipBytes);
    if(url.endsWith(`/${archive.zipName}.sha256`))return new Response(archive.checksumText);
    if(url.endsWith(`/tinka-v${candidateVersion}.compatibility.json`))return new Response(JSON.stringify({...embedded,archiveSha256:badDigest?'0'.repeat(64):createHash('sha256').update(archive.zipBytes).digest('hex')}));
    throw new Error('Unexpected test URL');
  };
  try{
    assert.deepEqual(await publishedLatest('bladnman/tinka',candidateVersion),{version:candidateVersion}); assert.equal(calls.length,1);
    const failed=await withAppLock(f.app,lockToken=>checkForUpdates(f.config,{context:f.context,explicit:true,lockToken}));
    assert.match(failed.message,/does not match the downloaded package/);
    assert.equal((await json(path.join(f.app,'package.json'))).version,priorVersion);
    badDigest=false;
    const result=await withAppLock(f.app,lockToken=>checkForUpdates(f.config,{context:f.context,explicit:true,lockToken}));
    assert(result.replaced);
    assert.equal((await json(path.join(f.app,'package.json'))).version,candidateVersion);
    assert.equal('version' in await json(path.join(f.project,'tinka/project.json')),false);
  }finally{globalThis.fetch=originalFetch;}
});

test('unresponsive latest endpoint has a bounded check timeout',async()=>{
  const server=createServer(()=>{}); await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const originalFetch=globalThis.fetch;
  globalThis.fetch=(_input,options)=>originalFetch(`http://127.0.0.1:${server.address().port}/`,options);
  const started=Date.now();
  try{await assert.rejects(publishedLatest('bladnman/tinka',priorVersion));assert(Date.now()-started<5000);}
  finally{globalThis.fetch=originalFetch;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('failed candidate health and pre-flight stage failure abort cleanly and preserve running server, config and project.json', async t => {
  const f = await fixture(t);
  const manifestPath = path.join(f.project, 'tinka/project.json');
  const manifestBefore = await readFile(manifestPath);
  const configBefore = await readFile(f.config.configPath);

  // (1) Pre-flight stage failure: broken cli.mjs in candidate archive aborts BEFORE stopping the live server!
  const cli = path.join(f.app, 'cli.mjs');
  await exec(node, [cli, 'start', '--config', f.config.configPath]);
  const liveBeforePreflight = await json(`${f.config.configPath}.pid.json`);
  const brokenStageSource = path.join(f.project, 'broken-stage-source');
  await mkdir(brokenStageSource);
  for (const file of sourceFiles) await cp(path.resolve(file), path.join(brokenStageSource, file), {recursive: true});
  await writeFile(path.join(brokenStageSource, 'lib/tools.mjs'), "throw new Error('corrupt staged module');\n");
  const badStage = JSON.parse((await exec(node, [path.join(brokenStageSource, 'scripts/package.mjs'), '--out', path.join(f.project, 'broken-stage-release')])).stdout);
  await assert.rejects(installArchive({zipBytes: await readFile(badStage.appZip), checksumText: await readFile(badStage.appChecksum, 'utf8'), zipName: path.basename(badStage.appZip), installDir: f.app, configPath: f.config.configPath}), /Staged app pre-flight check failed/);
  const liveAfterPreflight = await json(`${f.config.configPath}.pid.json`);
  assert.equal(liveAfterPreflight.pid, liveBeforePreflight.pid, 'Live server PID was never stopped when pre-flight stage check failed');

  // (2) Health verification failure after stage passes pre-flight rolls back app and recovers prior owned service.
  const brokenHealthSource = path.join(f.project, 'broken-health-source');
  await mkdir(brokenHealthSource);
  for (const file of sourceFiles) await cp(path.resolve(file), path.join(brokenHealthSource, file), {recursive: true});
  const serverFile = path.join(brokenHealthSource, 'server.mjs');
  await writeFile(serverFile, (await readFile(serverFile, 'utf8')).replace("app:'board-room'", "app:'broken-health'"));
  const badHealth = JSON.parse((await exec(node, [path.join(brokenHealthSource, 'scripts/package.mjs'), '--out', path.join(f.project, 'broken-health-release')])).stdout);
  const sourceBad = {zipBytes: await readFile(badHealth.appZip), checksumText: await readFile(badHealth.appChecksum, 'utf8'), zipName: path.basename(badHealth.appZip)};
  await assert.rejects(installArchive({...sourceBad, installDir: f.app, configPath: f.config.configPath}), /health identity/);
  const restored = await json(`${f.config.configPath}.pid.json`);
  const health = await fetch(`${restored.url}api/health`).then(response => response.json());
  assert.equal(health.version, priorVersion); assert.equal(health.configPath, f.config.configPath);
  assert.deepEqual(await readFile(f.config.configPath), configBefore);
  assert.deepEqual(await readFile(manifestPath), manifestBefore);
});

test('dead .pid.json cleanup, foreground serve stop, SSE updating broadcast, and inbox --watch reconnect across backend swap', async t => {
  const f = await fixture(t);
  const cli = path.join(f.app, 'cli.mjs');
  const pidFile = `${f.config.configPath}.pid.json`;

  // (a) Stale dead .pid.json is cleaned up without throwing ownership error on stopManaged or installArchive.
  await writeFile(pidFile, JSON.stringify({pid: 2147483647, token: 'stale-dead-token', configPath: f.config.configPath, state: 'ready'}));
  const stopDead = await stopManaged(await loadConfig(f.config.configPath));
  assert.equal(stopDead, 2147483647);
  assert.equal(await readRuntime(await loadConfig(f.config.configPath)), null);

  // (a2) A record whose PID now belongs to another program: the update clears it by itself, before the installed
  // app's own stop, which in older versions refuses. A live Tinka of this project is stopped as ever.
  const program = spawn(node, ['-e', 'setInterval(()=>{},1000)'], {stdio: 'ignore'}); t.after(() => program.kill('SIGKILL'));
  await new Promise(resolve => program.once('spawn', resolve));
  const leftover = {pid: program.pid, token: '00000000-0000-0000-0000-000000000000', configPath: f.config.configPath, state: 'ready', mode: 'managed', port: f.config.port, url: `http://127.0.0.1:${f.config.port}/`};
  await writeFile(pidFile, JSON.stringify(leftover));
  const updated = await installArchive({...archive, installDir: f.app, configPath: f.config.configPath});
  assert.match(updated.cleared, /^Tinka was not shut down properly last time\. That is cleared up now\.\nDetail: /);
  assert.equal(updated.restarted, false); process.kill(program.pid, 0);
  assert.deepEqual(await json(`${f.config.configPath}.old.pid.json`), leftover);
  await exec(node, [cli, 'start', '--config', f.config.configPath]);
  const running = await json(pidFile), over = await installArchive({...archive, installDir: f.app, configPath: f.config.configPath});
  assert.equal(over.cleared, undefined); assert.equal(over.restarted, true); assert.throws(() => process.kill(running.pid, 0), {code: 'ESRCH'});
  await exec(node, [cli, 'stop', '--config', f.config.configPath]);

  // (b) Foreground `cli.mjs serve` (even invoked with relative paths) records mode: 'foreground',
  // refuses foreign-checkout stopManaged, and stops cleanly via its own `cli.mjs stop` (or installArchive)!
  const fg = spawn(node, ['tinka/app/cli.mjs', 'serve', '--config', 'tinka/local/config.json'], {cwd: f.project, stdio: ['ignore', 'pipe', 'pipe']});
  t.after(() => { try { fg.kill('SIGTERM'); } catch {} });
  let serveOut = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('serve timeout')), 8000);
    fg.stdout.on('data', chunk => {
      serveOut += chunk.toString('utf8');
      if (serveOut.includes('listening on')) { clearTimeout(timer); resolve(); }
    });
    fg.once('exit', code => { clearTimeout(timer); reject(new Error(`serve exited early (${code})`)); });
  });
  const fgRecord = await json(pidFile);
  assert.equal(fgRecord.mode, 'foreground');
  await assert.rejects(stopManaged(await loadConfig(f.config.configPath)), /Tinka was not stopped: this project's Tinka runs on port .*\nkill \$\(lsof -nP -t -iTCP@127\.0\.0\.1:\d+ -sTCP:LISTEN\)$/s);
  const stoppedFg = await exec(node, [cli, 'stop', '--config', f.config.configPath]);
  assert.match(stoppedFg.stdout, new RegExp(`PID ${fgRecord.pid}`));
  assert.equal(await readRuntime(await loadConfig(f.config.configPath)), null);

  // (c) Start managed server + workspace + SSE client + `inbox --watch`, then run a real installArchive swap!
  await exec(node, [cli, 'tools', 'call', 'board.create', '--config', f.config.configPath, '--json', JSON.stringify({id: 'swap-board', title: 'Swap board'})]);
  await exec(node, [cli, 'start', '--config', f.config.configPath]);
  const beforeSwap = await json(pidFile);
  const healthBefore = await fetch(`${beforeSwap.url}api/health`).then(r => r.json());

  // Connect SSE stream to verify `installArchive` triggers `event: updating` before stopping the old server.
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${beforeSwap.url}api/events?workspace=${encodeURIComponent(healthBefore.workspaceId)}`, {signal: sseAbort.signal});
  const sseReader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseText = '';
  const collectSse = (async () => {
    try {
      for (;;) {
        const {value, done} = await sseReader.read();
        if (done) break;
        sseText += decoder.decode(value, {stream: true});
      }
    } catch {}
  })();

  // Start `inbox --watch` against the live server before the swap.
  const watcher = spawn(node, [cli, 'inbox', '--watch', '--timeout', '20', '--label', 'Swap Agent', '--config', f.config.configPath], {stdio: ['ignore', 'pipe', 'pipe']});
  t.after(() => { try { watcher.kill('SIGTERM'); } catch {} });
  // Wait until the server registers the watching agent.
  for (let i = 0; i < 40; i++) {
    const agents = await fetch(`${beforeSwap.url}api/agents`).then(r => r.json()).catch(() => ({watching: []}));
    if (agents.watching.length === 1) break;
    await new Promise(r => setTimeout(r, 50));
  }

  // Perform the live backend swap!
  const swapped = await installArchive({...archive, installDir: f.app, configPath: f.config.configPath});
  assert.equal(swapped.restarted, true);
  await collectSse;
  sseAbort.abort();
  assert.match(sseText, /event: updating\ndata: \{.*"to":/, 'Live SSE stream received event: updating before old server closed');

  const afterSwap = await json(pidFile);
  assert.equal(afterSwap.port, beforeSwap.port, 'Backend swap rebound the exact same port without hopping');
  assert.notEqual(afterSwap.pid, beforeSwap.pid);

  // Verify `inbox --watch` automatically reconnected to the new server and picks up a post-swap comment!
  let reconnected = false;
  for (let i = 0; i < 50; i++) {
    const agents = await fetch(`${afterSwap.url}api/agents`).then(r => r.json()).catch(() => ({watching: []}));
    if (agents.watching.length === 1) { reconnected = true; break; }
    await new Promise(r => setTimeout(r, 100));
  }
  assert.equal(reconnected, true, 'inbox --watch automatically reconnected to the swapped backend');

  let watchOutput = '';
  watcher.stdout.on('data', chunk => { watchOutput += chunk.toString('utf8'); });
  await exec(node, [cli, 'tools', 'call', 'feedback.comment', '--config', f.config.configPath, '--json', JSON.stringify({boardId: 'swap-board', author: {id: 'sam', label: 'Sam', kind: 'human'}, body: 'Delivered after swap', to: {kind: 'agent'}, status: 'sent'})]);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('inbox --watch did not exit on post-swap comment')), 6000);
    if (watcher.exitCode !== null) { clearTimeout(timer); return watcher.exitCode === 0 ? resolve() : reject(new Error(`inbox --watch exit ${watcher.exitCode}`)); }
    watcher.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`inbox --watch exit ${code}`)); });
  });
  assert.match(watchOutput, /Delivered after swap/);
});

test('every install and portable start keeps AGENTS.md and TINKA.md blocks current; manual layouts and failures are safe', async t => {
  const {PREVIOUS_TINKA_SECTIONS: [oneLiner, unmarked], tinkaBlock} = await import('../lib/project.mjs');
  const block = tinkaBlock();
  const f = await fixture(t);
  const agents = path.join(f.project, 'AGENTS.md'), claude = path.join(f.project, 'CLAUDE.md');
  const cli = path.join(f.app, 'cli.mjs'), configPath = f.config.configPath;
  const claudeText = `# Claude\n\n${oneLiner}\n`;
  await writeFile(agents, `# Rules\n\n${oneLiner}\n\n## After\n`); await writeFile(claude, claudeText);
  await policy(f, 'auto');
  const auto = await withAppLock(f.app, lockToken => checkForUpdates(f.config, {context: f.context, fetchLatest: async () => latest(), downloadRelease: source, lockToken}));
  assert.equal(auto.replaced, true);
  assert.doesNotMatch(auto.message, /project\.json/);
  assert.equal(await readFile(agents, 'utf8'), `# Rules\n\n${block}\n\n## After\n`);
  assert.equal(await readFile(claude, 'utf8'), claudeText);
  await policy(f, 'notify');
  await writeFile(agents, `# Rules\n\n${unmarked}\n`);
  const first = (await exec(node, [cli, 'start', '--config', configPath])).stdout;
  // The update's own restart did not use up the CLAUDE.md notice: this start is the first one anybody sees.
  // A saved port that another program took meanwhile adds start's own line about the new one.
  assert.match(first, /Updated the Tinka section in AGENTS\.md\.\nClaude Code can't see .*\n(?:Port \d+ was already in use\..*\n)?Tinka \/ Fixture started/);
  assert.equal(await readFile(agents, 'utf8'), `# Rules\n\n${block}\n`);
  const second = (await exec(node, [cli, 'start', '--config', configPath])).stdout;
  assert.doesNotMatch(second, /Tinka section|Warning|Claude Code/);
  assert.equal(await readFile(agents, 'utf8'), `# Rules\n\n${block}\n`);
  await exec(node, [cli, 'stop', '--config', configPath]);
  await rm(agents); await mkdir(agents);
  const warned = (await exec(node, [cli, 'start', '--config', configPath])).stdout;
  assert.match(warned, /^Warning: Tinka could not refresh AGENTS\.md: .*\n(?:Port \d+ was already in use\..*\n)?Tinka \/ Fixture started/m);
  await exec(node, [cli, 'stop', '--config', configPath]);
  const failedRefresh = await withAppLock(f.app, lockToken => checkForUpdates(f.config, {context: f.context, fetchLatest: async () => latest(), downloadRelease: source, explicit: true, lockToken}));
  assert.equal(failedRefresh.replaced, true);
  assert.equal(await readFile(claude, 'utf8'), claudeText);
  const manual = await fixture(t, false);
  const outside = path.join(manual.project, 'AGENTS.md');
  await writeFile(outside, `${oneLiner}\n`);
  assert.equal(manual.context.projectRoot, null);
  const plain = await withAppLock(manual.app, lockToken => checkForUpdates(manual.config, {context: manual.context, fetchLatest: async () => latest(), downloadRelease: source, explicit: true, lockToken}));
  assert.equal(plain.replaced, true); assert.doesNotMatch(plain.message, /AGENTS/);
  const manualStart = (await exec(node, [path.join(manual.app, 'cli.mjs'), 'start', '--config', manual.config.configPath])).stdout;
  assert.doesNotMatch(manualStart, /Tinka section|Warning/);
  assert.equal(await readFile(outside, 'utf8'), `${oneLiner}\n`);
});

test('silent automatic updates pause for major releases while explicit CLI update installs latest directly', async t => {
  const majorVersion = `${Number(priorVersion.split('.')[0]) + 1}.0.0`, shown = majorVersion.replace(/\.0$/, '');
  const next = await variant('major', majorVersion, [priorVersion]);
  const digest = createHash('sha256').update(next.archive.zipBytes).digest('hex');
  const f = await fixture(t); let downloads = 0;
  const options = extra => ({context: f.context, fetchLatest: async () => ({version: majorVersion, compatibility: {...next.embedded, archiveSha256: digest}}), downloadRelease: async () => { downloads++; return {...next.archive, compatibility: next.embedded}; }, ...extra});
  const versions = {fromVersion: priorVersion, toVersion: majorVersion, nodeVersion: '22.0.0', platform: 'linux'};
  assert.equal(compatibilityError(next.embedded, versions), MAJOR_UPDATE_CONSENT);
  assert.equal(compatibilityError(next.embedded, {...versions, allowMajor: true}), null);
  assert.equal(compatibilityError({...next.embedded, fromVersions: []}, {...versions, allowMajor: true}), null);
  // Silent policy === 'auto' pauses and offers major notice instead of replacing automatically.
  await policy(f, 'auto');
  const unattended = await withAppLock(f.app, lockToken => checkForUpdates(f.config, options({lockToken})));
  assert.equal(unattended.replaced, false);
  assert.match(unattended.message, new RegExp(`Tinka ${shown.replaceAll('.', '\\.')} is available.*This is a major update`));
  assert.equal(downloads, 0);
  assert.equal((await json(path.join(f.app, 'package.json'))).version, priorVersion);
  const status = await updateCommand(f.config, 'status', null, {context: f.context});
  assert.match(status.message, /policy: auto/);
  assert.match(status.message, /This is a major update/);
  await assert.rejects(updateCommand(f.config, 'check', null, options({major: true})), /--major goes with update \[now\]/);
  // Explicit `update now` (even without `--major`, and also accepting `--major`) installs the major release directly!
  const explicitInstall = await withAppLock(f.app, lockToken => updateCommand(f.config, 'now', null, options({lockToken})));
  assert.equal(explicitInstall.replaced, true);
  assert.equal(downloads, 1);
  assert.equal((await json(path.join(f.app, 'package.json'))).version, majorVersion);
  assert.equal('version' in await json(path.join(f.project, 'tinka/project.json')), false);
});

test('update now names old app history left outside the TINKA.md markers without changing it; status stays quiet', async t => {
  const f = await fixture(t);
  const guide = path.join(f.project, 'TINKA.md');
  const before = `${await readFile(guide, 'utf8')}\n## Published 0.7.10\n\nZIP SHA-256: \`${'ab'.repeat(32)}\`.\n`;
  await writeFile(guide, before);
  const upToDate = async () => ({version: priorVersion});
  const now = await withAppLock(f.app, lockToken => updateCommand(f.config, 'now', undefined, {context: f.context, fetchLatest: upToDate, lockToken}));
  assert.match(now.message, /\(up to date\)\.\nTINKA\.md has old app history .*"Moving old history out of TINKA\.md"/);
  assert.doesNotMatch((await updateCommand(f.config, 'status', undefined, {context: f.context})).message, /old app history/);
  assert.equal(await readFile(guide, 'utf8'), before);
  await writeFile(guide, before.replace(/\n## Published[\s\S]*$/, '\nPast app versions are in [tinka/HISTORY.md](tinka/HISTORY.md).\n'));
  const clean = await withAppLock(f.app, lockToken => updateCommand(f.config, 'now', undefined, {context: f.context, fetchLatest: upToDate, lockToken}));
  assert.doesNotMatch(clean.message, /old app history/);
});
