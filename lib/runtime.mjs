import {createHmac,randomUUID} from 'node:crypto';
import {readlinkSync} from 'node:fs';
import {spawn,execFile} from 'node:child_process';
import {mkdir,open,readFile,rename,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {appCommand,outside,sandboxed} from '../scripts/install.mjs';

const execFileAsync=promisify(execFile);
const appDir=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const cliPath=path.join(appDir,'cli.mjs');
const serverPath=path.join(appDir,'server.mjs');
export const STOP_TIMEOUT_MS=11000;
const START_LIMIT_MS=7000;
export function runtimePaths(config){return {pid:`${config.configPath}.pid.json`,old:`${config.configPath}.old.pid.json`,log:`${config.configPath}.log`};}
// What `ps` says about a PID. An empty answer means ps could not tell, which is
// neither "ours" nor "not ours". -ww: never cut off, whatever COLUMNS says.
// Without a UTF-8 locale ps rewrites accented letters, and a path would no longer match.
const PS_ENV={LC_ALL:process.platform==='darwin'?'en_US.UTF-8':'C.UTF-8'};
async function processCommand(pid){try{return (await execFileAsync('ps',['-ww','-p',String(pid),'-o','command='],{env:{...process.env,...PS_ENV}})).stdout.trim();}catch{return '';}}
// The command a person runs in their own terminal, outside any sandbox.
export const terminalCommand=(config,action)=>appCommand(appDir,config.configPath,action);
const runOutside=(config,action)=>outside(terminalCommand(config,action),action==='stop'?'May I stop Tinka?':undefined);
export const sandboxNotice=config=>`Tinka runs inside a sandbox, so this address can stop working when your command or turn ends. ${runOutside(config)}`;
function alive(pid){if(!Number.isSafeInteger(pid)||pid<1)return false;try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}}
// A PID means something only inside its own PID namespace (Linux containers).
function pidNamespace(){try{return readlinkSync('/proc/self/ns/pid');}catch{return '';}}
// Only the process that holds the record's token, at that PID, can answer a fresh
// challenge. The answer never shows the token.
export function runtimeProof(token,{challenge,configPath,pid=process.pid}){
  return createHmac('sha256',token).update(JSON.stringify(['tinka-runtime',challenge,pid,pidNamespace(),configPath])).digest('hex');
}
async function serverProves(record,config){
  if(record.appPath!==appDir||!Number.isInteger(record.port)||record.port<1||record.port>65535)return false;
  const challenge=randomUUID();
  try{
    const reply=await fetch(`http://127.0.0.1:${record.port}/api/health?challenge=${challenge}`,{signal:AbortSignal.timeout(1500),redirect:'error'});
    return reply.ok&&(await reply.json()).proof===runtimeProof(record.token,{challenge,configPath:config.configPath,pid:record.pid});
  }catch{return false;}
}
export const ownedProcess=async(record,config)=>await processOwnership(record,config)==='ours';
// 'ours', 'foreign' or 'unknown'. Only 'ours' may be signaled or reused, and
// 'unknown' (ps could not look and the server did not prove itself) is reported as such.
export async function processOwnership(record,config){
  if(!record||!Number.isSafeInteger(record.pid)||record.pid<1||record.configPath!==config.configPath||typeof record.token!=='string'||!/^[0-9a-f-]{36}$/.test(record.token))return 'foreign';
  if(!alive(record.pid))return 'foreign';
  const command=await processCommand(record.pid);
  if(!command)return await serverProves(record,config)?'ours':'unknown';
  if(command.includes(cliPath)&&command.includes(config.configPath)&&command.includes(record.token)&&command.includes('serve'))return 'ours';
  if(record.mode==='foreground'&&record.appPath===appDir){
    const relCli=typeof record.cwd==='string'&&record.cwd?path.relative(record.cwd,cliPath):'';
    const entryCandidates=[cliPath,serverPath,record.entryArg,relCli].filter(v=>typeof v==='string'&&v.length>0);
    const hasEntry=(entryCandidates.some(v=>command.includes(v))||(record.cwd===appDir&&command.includes(path.basename(cliPath))))&&(argument(command,'serve')||command.includes(path.basename(serverPath)));
    const hasConfig=command.includes(config.configPath)||(typeof record.configArg==='string'&&record.configArg.length>0&&command.includes(record.configArg));
    if(!hasEntry||!hasConfig)return 'foreign';
    if(argument(command,config.configPath))return 'ours';
    // Relative paths fit any project's Tinka, so the server itself must say it is this one.
    // One from before 1.24 cannot prove more than that.
    const challenge=randomUUID(),seen=await answersAt(record,`?challenge=${challenge}`);
    return seen.configPath===config.configPath&&(seen.proof===undefined||seen.proof===runtimeProof(record.token,{challenge,configPath:config.configPath,pid:record.pid}))?'ours':'foreign';
  }
  return 'foreign';
}
// Who answers at a record's address: its health reply ({} when it is no Tinka), or
// {failed} with why it could not be asked.
export async function answersAt(record,query=''){
  try{
    const reply=await fetch(`${record.url}api/health${query}`,{signal:AbortSignal.timeout(1500),redirect:'error'}),text=await reply.text();
    try{return Object(JSON.parse(text));}catch{return {};}
  }catch(error){return {failed:error.cause?.code||error.name};}
}
export const sameProject=(seen,config)=>['configPath','boardsRoot','projectLabel'].every(key=>seen[key]===config[key]);
// True when `value` stands in a command as a whole argument, not as part of a longer path.
const argument=(command,value)=>typeof value==='string'&&value!==''&&` ${command} `.replaceAll('=',' ').includes(` ${value.replaceAll('=',' ')} `);
// Node with a Tinka server as its script, and not a shell or a tool that only mentions one.
function runsServer(command,app){
  const node=[process.execPath,/^\S*/.exec(command)[0]].find(value=>command.startsWith(`${value} `)&&/^node(\.exe)?$/.test(path.basename(value)));
  if(!node)return false;
  const rest=command.slice(node.length+1).replace(/^(?:--\S+ )*/,''),script=typeof app==='string'&&rest.startsWith(`${app}/`)?rest.slice(app.length+1):rest;
  return /^\S*\b(?:cli\.mjs serve|server\.mjs)(?: |$)/.test(script);
}
// What a record may still mean, outside a sandbox: null when it is clearly left over (its
// PID can belong to any program after a restart of the computer), else what was found.
// Doubt keeps the record. `end`, a command that ends the server, is only for a process that
// is certainly this project's server; in doubt `look` only shows what it is.
async function mayStillRun(record,config){
  const age=Date.now()-record.startedAt;
  if(record.state==='starting'&&age>=0&&age<START_LIMIT_MS)return {starting:true};
  const command=await processCommand(record.pid);
  if(!command&&!alive(record.pid))return null;
  const seen=await answersAt(record),answers=seen.configPath===config.configPath;
  const own=record.configPath===config.configPath,serves=/\bserve\b|\bserver\.mjs\b/.test(command);
  const token=own&&argument(command,record.token),named=argument(command,config.configPath);
  // A foreground Tinka may show only relative paths, and without ps nothing is shown.
  // Records from 1.11 and before do not say how it was started.
  const unclear=!command||(own&&serves&&record.mode!=='managed'&&(!record.configArg||argument(command,record.configArg)));
  const absent=record.state==='ready'&&(seen.failed==='ECONNREFUSED'||!seen.failed&&!answers);
  if(!answers&&!token&&!(serves&&named)&&(!unclear||absent))return null;
  const byPid=runsServer(command,record.appPath)&&(token||argument(command,`--config ${config.configPath}`));
  return {
    url:answers&&sameProject(seen,config)?record.url:null,
    where:answers&&!byPid?`on port ${record.port}`:`as PID ${record.pid}${command?`: ${command.replace(/(--managed-token[= ])\S+/,'$1…')}`:', which could not be looked up'}`,
    // Another program may hold the same port on another address, so the address is part of it.
    end:byPid?`kill ${record.pid}`:answers?`kill $(lsof -nP -t -iTCP@127.0.0.1:${record.port} -sTCP:LISTEN)`:null,
    look:process.platform==='linux'&&!command?`tr '\\0' ' ' </proc/${record.pid}/cmdline`:`ps -ww -p ${record.pid} -o command=`
  };
}
const CLEARED={start:'That is cleared up now, and it is running.',stop:'That is cleared up now; it is not running.',update:'That is cleared up now.'};
// The one place where start, stop and an update (scripts/install.mjs) clear a left-over
// record. Returns the lines for the person. A record that may still mean a Tinka of this
// project stays: an update gets '' and goes on to stop it, the others an error that says
// what was found. Commands that only read ('read') never clear it. No process is ever
// signaled here.
export async function setAsideRecord(record,config,action){
  const found=await mayStillRun(record,config);
  if(action==='read'){
    if(!found)return '';
    throw new Error(`${found.starting?'Tinka is still starting. Try again in a moment.':"It is not certain that this project's Tinka is running. Run start, which says what to do:"}${found.starting?'':`\n${terminalCommand(config)}`}`);
  }
  if(found&&action==='update')return '';
  if(found?.starting)throw new Error(`Tinka is still starting. Try again in a moment. No process was changed.`);
  if(found){
    const {url,where,end,look}=found;
    const what=url&&action==='start'?`This project's Tinka answers on ${url}\nGive this address to the person. The saved record does not fit it, so it was left as it is.`
      :`Tinka was not ${action==='start'?'started':'stopped'}: ${end?"this project's Tinka runs":"a program that may be this project's Tinka runs"} ${where}${end?', but the saved record does not fit it':''}. It was left as it is.`;
    const next=end?`Ask the person first; this command ends it${action==='start'?', then run start again':''}:\n${end}`
      :`This command only shows what it is. If it is this project's Tinka, ask the person before ending it. If it is not, remove ${runtimePaths(config).pid} and run ${action} again:\n${look}`;
    throw new Error(`${what} ${next}`);
  }
  const {pid,old}=runtimePaths(config),recovery=`${pid}.recovery`;
  try{await mkdir(recovery);}catch(error){if(error.code==='EEXIST')throw new Error(`This config is already starting or recovering. Retry shortly; stale recovery directory: ${recovery}`);throw error;}
  try{
    const current=await readRuntime(config);
    if(current?.pid!==record.pid||current.token!==record.token)throw new Error(`Tinka was just started or stopped by another command. Run ${action} again.`);
    await rename(pid,old);
  }finally{await rm(recovery,{recursive:true,force:true});}
  return `${record.configPath===config.configPath?'Tinka was not shut down properly last time.':'This project came with the saved record of a Tinka in another folder.'} ${CLEARED[action]}\nDetail: the old record named PID ${record.pid}, which is not this project's Tinka; that program was not touched.\n`;
}
export async function readRuntime(config){
  try{return JSON.parse(await readFile(runtimePaths(config).pid,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function runtimeRecord(config,token,state,{mode='managed',configArg,entryArg,cwd=process.cwd(),sandbox}={}){
  return {pid:process.pid,configPath:config.configPath,appPath:appDir,token,state,mode,...(sandbox?{sandbox:true}:{}),...(typeof configArg==='string'&&configArg?{configArg}:{}),...(typeof entryArg==='string'&&entryArg?{entryArg}:{}),...(typeof cwd==='string'&&cwd?{cwd}:{}),port:config.port,url:`http://127.0.0.1:${config.port}/`,version:config.version,startedAt:Date.now()};
}
async function createClaim(config,token,extra){
  const file=await open(runtimePaths(config).pid,'wx');
  try{await file.writeFile(`${JSON.stringify(runtimeRecord(config,token,'starting',extra),null,2)}\n`);await file.sync();}finally{await file.close();}
}
// The claim precedes binding and saving a chosen port, so concurrent starts of
// one config cannot launch a second instance or change the first one's URL.
export async function claimRuntime(config,token,extra={}){
  try{await createClaim(config,token,extra);return;}catch(error){if(error.code!=='EEXIST')throw error;}
  const recovery=`${runtimePaths(config).pid}.recovery`;
  try{await mkdir(recovery);}catch(error){if(error.code==='EEXIST')throw new Error(`This config is already starting or recovering. Retry shortly; stale recovery directory: ${recovery}`);throw error;}
  try{
    const prior=await readRuntime(config);
    if(prior&&alive(prior.pid))throw new Error(`This config is already running or starting (PID ${prior.pid}). No process was changed.`);
    if(prior)await rm(runtimePaths(config).pid);
    await createClaim(config,token,extra);
  }finally{await rm(recovery,{recursive:true,force:true});}
}
export async function writeRuntime(config,token,{portChange,mode,configArg,entryArg}={}){
  const prior=await readRuntime(config);
  if(prior?.pid!==process.pid||prior.token!==token)throw new Error('Runtime claim was lost.');
  const record={...runtimeRecord(config,token,'ready',{mode:mode||prior.mode||'managed',configArg:configArg??prior.configArg,entryArg:entryArg??prior.entryArg,cwd:prior.cwd,sandbox:prior.sandbox}),startedAt:prior.startedAt,...(portChange?{portChange}:{})};
  const temporary=`${runtimePaths(config).pid}.${token}.tmp`;
  try{await writeFile(temporary,`${JSON.stringify(record,null,2)}\n`,{flag:'wx'});await rename(temporary,runtimePaths(config).pid);}
  finally{await rm(temporary,{force:true});}
  return record;
}
export async function removeRuntime(config,token){
  const record=await readRuntime(config);
  if(record?.pid===process.pid&&record.token===token)await rm(runtimePaths(config).pid,{force:true});
}
export async function startManaged(config,{lockToken}={}){
  const paths=runtimePaths(config);
  const prior=await readRuntime(config);
  if(prior&&alive(prior.pid))throw new Error(`This config is already running or starting (PID ${prior.pid}). No process was changed.`);
  const token=randomUUID();
  const logfile=await open(paths.log,'a');
  const logStart=(await logfile.stat()).size;
  const child=spawn(process.execPath,[cliPath,'serve','--config',config.configPath,'--managed-token',token],{detached:true,stdio:['ignore',logfile.fd,logfile.fd],env:{...process.env,...(lockToken?{TINKA_OPERATION_TOKEN:lockToken,TINKA_SKIP_UPDATE:'1'}:{})}});
  let launchError;child.on('error',error=>{launchError=error;});
  child.unref();await logfile.close();
  const deadline=Date.now()+START_LIMIT_MS;
  while(Date.now()<deadline){
    // An exclusive newly-created record may still be receiving its first bytes.
    const record=await readRuntime(config).catch(error=>{if(error instanceof SyntaxError)return null;throw error;});
    // Only the child just spawned was given this token, so its own record proves it.
    if(record?.pid===child.pid&&record.token===token&&record.state==='ready')return record;
    if(launchError||!alive(child.pid))break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  if(alive(child.pid))child.kill('SIGTERM');
  const detail=(await readFile(paths.log)).subarray(logStart).toString('utf8').trim();
  const reason=launchError?.message||detail||`Check ${paths.log}.`;
  if(/\blisten (EPERM|EACCES)\b/.test(reason)&&await sandboxed())throw new Error(`Tinka is not running: this sandbox does not allow a local server. Boards already made are safe and appear once it runs; the board tools still work. ${runOutside(config)}`);
  throw new Error(`Tinka did not start. ${reason}`);
}
// `say` gets the lines for the person when there was only a left-over record to clear.
export async function stopManaged(config,say=()=>{}){
  const record=await readRuntime(config);
  if(!record)throw new Error('Tinka has no managed PID file.');
  if(Number.isSafeInteger(record.pid)&&record.pid>=1&&!alive(record.pid)){
    const current=await readRuntime(config);
    if(current?.pid===record.pid&&current?.token===record.token)await rm(runtimePaths(config).pid,{force:true});
    return record.pid;
  }
  const ownership=await processOwnership(record,config);
  if(ownership!=='ours'){
    if(await sandboxed())throw new Error(`Tinka was not stopped: this sandbox does not allow checking whether it still runs. ${runOutside(config,'stop')}`);
    say(await setAsideRecord(record,config,'stop'));return record.pid;
  }
  try{process.kill(record.pid,'SIGTERM');}
  catch(error){
    if(error.code!=='EPERM'||!await sandboxed())throw error;
    throw new Error(`This Tinka (PID ${record.pid}) is still running: this sandbox does not let one command stop a program that another started. ${runOutside(config,'stop')}`);
  }
  const deadline=Date.now()+STOP_TIMEOUT_MS;
  while(Date.now()<deadline&&alive(record.pid))await new Promise(resolve=>setTimeout(resolve,50));
  if(alive(record.pid))throw new Error('Tinka did not stop within 11 seconds.');
  // Never delete a successor's claim if a new start raced with shutdown.
  const current=await readRuntime(config);
  if(current?.token===record.token)await rm(runtimePaths(config).pid,{force:true});
  return record.pid;
}
