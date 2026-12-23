import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {chmod,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {processOwnership,readRuntime,runtimePaths,stopManaged,terminalCommand} from '../lib/runtime.mjs';
import {buildRelease} from '../scripts/package.mjs';
import {installArchive,main as install} from '../scripts/install.mjs';

// Agent sandboxes on macOS refuse `ps`. This whole file runs that way: a `ps` that
// cannot run comes first on PATH. `allowed` is the environment with the real one.
const allowed={...process.env};delete allowed.CODEX_SANDBOX;
const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-sandbox-')));
await mkdir(path.join(root,'bin'));
await writeFile(path.join(root,'bin/ps'),'#!/bin/sh\nexit 126\n');await chmod(path.join(root,'bin/ps'),0o755);
process.env.PATH=`${path.join(root,'bin')}${path.delimiter}${process.env.PATH}`;
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),cli=path.join(app,'cli.mjs');
const exec=promisify(execFile);
const run=(command,config,{env=process.env,entry=cli}={})=>exec(process.execPath,[entry,command,'--config',config],{env});
const health=(url,query='')=>fetch(`${url}api/health${query}`).then(reply=>reply.json());
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const started=[];
// Runs the last line of a message, the command it gives, in a shell with no Node on PATH.
const runAdvice=text=>exec('/bin/sh',['-c',text.trim().split('\n').at(-1)],{env:{...allowed,PATH:'/usr/bin:/bin'}});
const refuse=path.join(root,'refuse-listen.mjs');
await writeFile(refuse,"import net from 'node:net';net.Server.prototype.listen=function(port,host){queueMicrotask(()=>this.emit('error',Object.assign(new Error(`listen EPERM: operation not permitted ${host}:${port}`),{code:'EPERM'})));return this;};\n");
const unlistened={...process.env,NODE_OPTIONS:`--import=${refuse}`};
after(async()=>{for(const [config,entry] of started)await run('stop',config,{entry,env:allowed}).catch(()=>{});await rm(root,{recursive:true,force:true});});
async function project(name,entry){
  const config=path.join(root,name,'config.json');
  await main(['init','--config',config,'--boards',path.join(root,name,'boards'),'--label',name]);
  started.push([config,entry]);
  return config;
}
async function bystander(t){
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  t.after(()=>child.kill('SIGKILL'));
  await new Promise(resolve=>child.once('spawn',resolve));
  return child.pid;
}

test('start, return, stop and restart work where ps is refused, and start says how to keep it running',async()=>{
  const file=await project('refused'),config=await loadConfig(file);
  const first=await run('start',file),record=await readRuntime(config);
  assert.match(first.stdout,new RegExp(`Tinka / refused started on ${record.url} \\(PID ${record.pid}\\)`));
  assert.match(first.stdout,/Tinka runs inside a sandbox, so this address can stop working.*ask for permission \("May I start Tinka so that it keeps running after I finish\?"\).*own terminal:\n/);
  assert.doesNotMatch(first.stdout,/no further check/);
  assert(first.stdout.trim().endsWith(terminalCommand(config)));
  assert.equal(record.sandbox,true);
  assert.equal((await health(record.url)).projectLabel,'refused');
  const again=await run('start',file);
  assert.match(again.stdout,new RegExp(`already running on ${record.url} \\(PID ${record.pid}\\)`));
  assert.match((await run('stop',file)).stdout,new RegExp(`PID ${record.pid}`));
  assert.equal(alive(record.pid),false);assert.equal(await readRuntime(config),null);
  await run('start',file);
  assert.equal((await readRuntime(await loadConfig(file))).url,record.url);
});

test('a ps refused at once, as macOS sandboxes do it, counts as a sandbox and never stops start',async()=>{
  const file=await project('spawned'),refusePs=path.join(root,'refuse-ps.mjs');
  await writeFile(refusePs,"import {ChildProcess} from 'node:child_process';const spawn=ChildProcess.prototype.spawn;ChildProcess.prototype.spawn=function(options){if(options.file==='ps')throw Object.assign(new Error('spawn EPERM'),{code:'EPERM'});return spawn.call(this,options);};\n");
  const env={...allowed,NODE_OPTIONS:`--import=${refusePs}`};
  assert.match((await run('start',file,{env})).stdout,/started on .*\nTinka runs inside a sandbox/);
  assert.match((await run('start',file,{env})).stdout,/already running on/);
  assert.match((await run('stop',file,{env})).stdout,/Tinka stopped/);
});

test('a start outside the sandbox takes over at the same address, and the sandbox then reuses it quietly',async()=>{
  const file=await project('takeover');
  await run('start',file);
  const inside=await readRuntime(await loadConfig(file));
  const moved=await run('start',file,{env:allowed}),outside=await readRuntime(await loadConfig(file));
  assert.match(moved.stdout,/was running inside a sandbox\. It now runs outside it/);assert.doesNotMatch(moved.stdout,/can stop working/);
  assert.notEqual(outside.pid,inside.pid);assert.equal(alive(inside.pid),false);assert.equal(outside.url,inside.url);assert.equal(outside.sandbox,undefined);
  const back=await run('start',file);
  assert.match(back.stdout,new RegExp(`already running on ${outside.url} \\(PID ${outside.pid}\\)`));assert.doesNotMatch(back.stdout,/can stop working/);
  // Both a new and a found server were asked, so start says so on the line with the address.
  for(const text of [moved.stdout,back.stdout])assert(text.trim().split('\n').at(-1).endsWith(`on ${outside.url} (PID ${outside.pid}). Checked: it answers for this project. Give this address to the person; no further check is needed.`));
});

test('an unproven or reused PID is never stopped or reused, with or without ps',async t=>{
  const ours=await project('reused'),other=await project('neighbour');
  await run('start',other);
  const neighbour=await readRuntime(await loadConfig(other)),config=await loadConfig(ours),pid=await bystander(t);
  const liar=http.createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({app:'board-room',configPath:config.configPath,pid,proof:'0'.repeat(64)}));});
  await new Promise(resolve=>liar.listen(0,'127.0.0.1',resolve));t.after(()=>liar.close());
  // Nothing at the saved port, another project's Tinka there, and a server that lies.
  for(const port of [config.port,neighbour.port,liar.address().port]){
    const record={pid,configPath:config.configPath,appPath:app,token:randomUUID(),state:'ready',mode:'managed',port,url:`http://127.0.0.1:${port}/`,version:config.version};
    await writeFile(runtimePaths(config).pid,JSON.stringify(record));
    assert.equal(await processOwnership(record,config),'unknown');
    await assert.rejects(run('stop',ours),error=>/ownership could not be validated/.test(error.stderr)&&error.stderr.includes(terminalCommand(config,'stop')));
    await assert.rejects(run('start',ours),error=>error.stderr.startsWith(port===config.port?"This project's Tinka is not running: nothing answers at its last address.":"Nothing at its last address could be confirmed as this project's Tinka, so it is probably not running.")&&!/https?:\/\//.test(error.stderr)&&error.stderr.trim().endsWith(terminalCommand(config)));
    for(const command of ['stop','start'])await assert.rejects(run(command,ours,{env:allowed}),/could not be validated|unverified/);
    assert(alive(pid));assert(alive(neighbour.pid));
    assert.deepEqual(JSON.parse(await readFile(runtimePaths(config).pid,'utf8')),record);
  }
  // A Tinka from before 1.24 says who it is but cannot prove it: its address is given, it is not changed.
  const older=http.createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({app:'board-room',configPath:config.configPath,boardsRoot:config.boardsRoot,projectLabel:config.projectLabel}));});
  await new Promise(resolve=>older.listen(0,'127.0.0.1',resolve));t.after(()=>older.close());
  const url=`http://127.0.0.1:${older.address().port}/`;
  await writeFile(runtimePaths(config).pid,JSON.stringify({pid,configPath:config.configPath,appPath:app,token:randomUUID(),state:'ready',mode:'managed',port:older.address().port,url,version:'1.23.0'}));
  await assert.rejects(run('start',ours),error=>error.stderr.startsWith(`This project's Tinka answers on ${url}\nGive this address to the person.`)&&/May I start Tinka/.test(error.stderr));
  assert(alive(pid));
  // The neighbour's own token at the wrong PID, or a wrong token at its PID, prove nothing.
  const at=await loadConfig(other);
  assert.equal(await processOwnership(neighbour,at),'ours');
  assert.equal(await processOwnership({...neighbour,pid},at),'unknown');
  assert.equal(await processOwnership({...neighbour,token:randomUUID()},at),'unknown');
  // A record whose process is gone is still cleared by a normal start.
  await writeFile(runtimePaths(config).pid,JSON.stringify({pid:2147483647,configPath:config.configPath,appPath:app,token:randomUUID(),state:'ready',port:config.port}));
  assert.match((await run('start',ours)).stdout,/started on/);
  await stopManaged(await loadConfig(ours));
  assert(alive(neighbour.pid));assert.equal((await health(neighbour.url)).projectLabel,'neighbour');
});

test('health proves the owner only to a challenge and never shows the token',async()=>{
  const file=await project('proof');await run('start',file);
  const record=await readRuntime(await loadConfig(file));
  assert.equal((await health(record.url)).proof,undefined);
  assert.equal((await health(record.url,'?challenge=short')).proof,undefined);
  const [one,two]=await Promise.all([1,2].map(()=>health(record.url,`?challenge=${randomUUID()}`)));
  assert.match(one.proof,/^[0-9a-f]{64}$/);assert.notEqual(one.proof,two.proof);
  assert(!JSON.stringify([one,two]).includes(record.token));
});

test('where a sandbox refuses the listening address, start says nothing is running and prints no address',async()=>{
  const file=await project('unlisted'),config=await loadConfig(file);
  await assert.rejects(run('start',file,{env:unlistened}),error=>{
    assert.match(error.stderr,/^Tinka is not running: this sandbox does not allow a local server\. Boards already made are safe/);
    assert(error.stderr.indexOf('ask for permission')<error.stderr.indexOf('own terminal'));
    assert(error.stderr.trim().endsWith(terminalCommand(config)));assert.doesNotMatch(error.stderr,/127\.0\.0\.1|https?:/);
    return true;
  });
  assert.equal(await readRuntime(config),null);
});

test('replacing the app restarts the running board where ps is refused',async()=>{
  const release=await buildRelease({outDir:path.join(root,'release')});
  const archive={zipBytes:await readFile(release.appZip),checksumText:await readFile(release.appChecksum,'utf8'),zipName:path.basename(release.appZip)};
  const installDir=path.join(root,'updated','app'),entry=path.join(installDir,'cli.mjs');
  await installArchive({...archive,installDir});
  const file=await project('updated',entry);
  await run('start',file,{entry});
  const before=await readRuntime(await loadConfig(file));
  const result=await installArchive({...archive,installDir,configPath:file});
  const now=await readRuntime(await loadConfig(file));
  assert.equal(result.restarted,true);assert.equal(alive(before.pid),false);assert.notEqual(now.pid,before.pid);assert.equal(now.url,before.url);
  assert.equal((await health(now.url)).projectLabel,'updated');
});

test('without a local server a first install stands and one command starts it; an update leaves the working app alone',async()=>{
  const release=await buildRelease({outDir:path.join(root,'release-refused')}),project=path.join(root,'it\'s new'),installer=path.join(app,'scripts/install.mjs');
  await mkdir(project);
  const args=['--project',project,'--zip',release.appZip,'--checksum',release.appChecksum],entry=path.join(project,'tinka/app/cli.mjs'),file=path.join(project,'tinka/local/config.json');
  const first=await exec(process.execPath,[installer,...args],{env:unlistened});
  started.push([file,entry]);
  assert.match(first.stdout,/^Installed Tinka /);assert.match(first.stdout,/Tinka is installed but not running: this sandbox does not allow a local server\. Run this outside the sandbox: ask for permission/);
  assert.match((await runAdvice(first.stdout)).stdout,/started on http/);
  const config=await loadConfig(file),running=await readRuntime(config),receipt=await readFile(path.join(project,'tinka/app/INSTALLATION.json'),'utf8');
  // Running or stopped, the installed app is not touched, and the same install works outside.
  const refused=error=>{
    assert.match(error.stderr,/^Tinka was not updated; Tinka [\d.]+ is still in place\. This sandbox does not allow the local server that checks an update\. Run this outside the sandbox: ask for permission \("May I update Tinka\?"\)/);
    return true;
  };
  await assert.rejects(exec(process.execPath,[installer,...args],{env:unlistened}),refused);
  assert(alive(running.pid));assert.equal(await readFile(path.join(project,'tinka/app/INSTALLATION.json'),'utf8'),receipt);
  await run('stop',file,{entry,env:allowed});
  let advice;await assert.rejects(exec(process.execPath,[installer,...args],{env:unlistened}),error=>{advice=error.stderr;return refused(error);});
  assert.equal(await readFile(path.join(project,'tinka/app/INSTALLATION.json'),'utf8'),receipt);
  assert.match((await runAdvice(advice)).stdout,/^Installed Tinka .*Backup:/);
});

test('an update that may not stop the running Tinka says the version before is in place and how to repeat it',async()=>{
  const release=await buildRelease({outDir:path.join(root,'release-stop')}),project=path.join(root,'held');
  await mkdir(project);
  const args=['--project',project,'--zip',release.appZip,'--checksum',release.appChecksum],file=path.join(project,'tinka/local/config.json'),entry=path.join(project,'tinka/app/cli.mjs');
  await install(args);started.push([file,entry]);await run('start',file,{entry});
  const record=await readRuntime(await loadConfig(file)),hold=path.join(root,'refuse-signal.mjs');
  await writeFile(hold,"const kill=process.kill;process.kill=(pid,signal)=>{if(signal==='SIGTERM')throw Object.assign(new Error('kill EPERM'),{code:'EPERM'});return kill.call(process,pid,signal);};\n");
  await assert.rejects(exec(process.execPath,[path.join(app,'scripts/install.mjs'),...args],{env:{...process.env,NODE_OPTIONS:`--import=${hold}`}}),error=>{
    assert.match(error.stderr,/^Tinka was not updated; Tinka [\d.]+ is still in place\. Managed stop failed: This Tinka/);
    assert.equal(error.stderr.match(/Run this outside/g).length,1);assert.match(error.stderr.trim().split('\n').at(-1),/scripts\/install\.mjs' ?|scripts\/install\.mjs /);
    return true;
  });
  assert(alive(record.pid));assert.equal((await health(record.url)).projectLabel,'held');
});

test('a command that needs the running Tinka asks to be run again itself outside the sandbox',async()=>{
  const file=await project('linked');
  const created=JSON.parse((await exec(process.execPath,[cli,'tools','call','board.create','--config',file,'--json',JSON.stringify({id:'plan',title:'Plan'})])).stdout);
  assert.equal(created.linkPath,'/boards/plan/');
  await run('start',file,{env:allowed});
  // As with the network refused: ps cannot look and the server cannot be asked.
  const mute=path.join(root,'refuse-fetch.mjs');await writeFile(mute,"globalThis.fetch=async()=>{throw new TypeError('fetch failed',{cause:Object.assign(new Error('connect EPERM'),{code:'EPERM'})});};\n");
  const {url}=await readRuntime(await loadConfig(file));let advice;
  await assert.rejects(exec(process.execPath,[cli,'link','plan','--config',file],{env:{...process.env,NODE_OPTIONS:`--import=${mute}`}}),error=>{advice=error.stderr;assert.equal(advice.split('\n')[0],`Last known address, not checked just now: ${url}`);assert.doesNotMatch(advice,/ start --config/);assert.match(advice,/"May I ask the running Tinka for this\?"/);return true;});
  assert.match((await runAdvice(advice)).stdout,/\/boards\/plan\//);
});

test('start never says it checked an address it could not reach',async()=>{
  const file=await project('unchecked'),mute=path.join(root,'mute-start.mjs');
  await writeFile(mute,"globalThis.fetch=async()=>{throw new TypeError('fetch failed');};\n");
  const {stdout}=await run('start',file,{env:{...allowed,NODE_OPTIONS:`--import=${mute}`}});
  assert.match(stdout,/started on http/);assert.doesNotMatch(stdout,/Checked|no further check/);
});
