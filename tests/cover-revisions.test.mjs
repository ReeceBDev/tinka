// Home's covers must notice every change on disk, stay still otherwise, and be cheap to ask for.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs,{mkdtemp,mkdir,readdir,rename,rm,stat,symlink,unlink,utimes,writeFile} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {coverRevisions} from '../lib/board-covers.mjs';

// A file's contents are remembered only once it has rested for two seconds. Tests move
// the clock instead of waiting: `at(ms)` makes every file look that much older.
const realNow=Date.now;
const at=ms=>{const now=realNow()+ms;Date.now=()=>now;};
const rest=()=>at(10_000);
async function fixture(t,files){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-cover-revisions-')),work=path.join(root,'work');
  t.after(()=>{Date.now=realNow;return rm(root,{recursive:true,force:true});});
  await mkdir(path.join(root,'boards/.tinka'),{recursive:true});await mkdir(work);
  const file=name=>path.join(work,name);
  for(const [name,text] of Object.entries(files)){await mkdir(path.dirname(file(name)),{recursive:true});await writeFile(file(name),text);}
  const config={configPath:path.join(root,'config.json'),boardsRoot:path.join(root,'boards')},roots={work:{path:'../../work'}};
  const tile=(name,rootId='work')=>({id:name,kind:/\.html$/.test(name)?'html':'image',resource:{rootId,path:name}});
  const look=async(names,rootId)=>{const tiles=names.map(name=>tile(name,rootId));await coverRevisions(config,{board:{tiles}},roots);return Object.fromEntries(tiles.map(t=>[t.id,t.revision]));};
  return {root,work,file,config,roots,look};
}
// Stand in for one file system call while `action` runs, in the app's modules too.
async function during(name,wrap,action){
  const original=fs[name];fs[name]=wrap(original);syncBuiltinESMExports();
  try{return await action();}finally{fs[name]=original;syncBuiltinESMExports();}
}
async function countReads(work,action){
  const read=[],inside=path.basename(path.dirname(work));
  await during('readFile',original=>(target,...rest)=>{if(String(target).includes(inside))read.push(path.basename(String(target)));return original(target,...rest);},action);
  return read;
}

test('a remembered cover refreshes for every kind of change on disk, and only then',{concurrency:false},async t=>{
  const page=body=>`<!doctype html>${body}`;
  const f=await fixture(t,{
    'own.html':page('one'),
    'script.html':page('<script src="js/app.js"></script>'),'js/app.js':'import "./part.js";','js/part.js':'let a=1;',
    'style.html':page('<link rel="stylesheet" href="look.css">'),'look.css':'a{background:url(back.svg)}','back.svg':'<svg id="a"/>',
    'image.html':page('<img src="shot.png">'),'shot.png':'image-one',
    'older.html':page('<script src="old.js"></script>'),'old.js':'let old=1;',
    'gone.html':page('<script src="gone.js"></script>'),'gone.js':'1',
    'late.html':page('<script src="late.js"></script>'),
    'adds.html':page('nothing'),'added.js':'let x=1;',
    'photo.png':'photo-one','still.html':page('<script src="js/still.js"></script>'),'js/still.js':'0'});
  const names=['own.html','script.html','style.html','image.html','older.html','gone.html','late.html','adds.html','photo.png','still.html'];
  await rest();
  const before=await f.look(names);
  assert.ok(Object.values(before).every(value=>/^[0-9a-f]{64}$/.test(value)));
  const read=await countReads(f.work,async()=>assert.deepEqual(await f.look(names),before,'nothing changed, so no picture reloads'));
  assert.deepEqual(read,[],'an unchanged file is not read again');

  await writeFile(f.file('own.html'),page('two'));                  // same size
  await writeFile(f.file('js/part.js'),'let a=2;');                 // a script loaded by a script
  await writeFile(f.file('back.svg'),'<svg id="b"/>');              // an image loaded by a style
  await writeFile(f.file('shot.png'),'IMAGE-ONE');
  await writeFile(f.file('next'),'let old=2;');await utimes(f.file('next'),new Date(2001,0,1),new Date(2001,0,1));await rename(f.file('next'),f.file('old.js'));
  await unlink(f.file('gone.js'));
  await writeFile(f.file('late.js'),'1');
  await writeFile(f.file('adds.html'),page('<script src="added.js"></script>'));
  await writeFile(f.file('photo.png'),'PHOTO-ONE');
  const after=await f.look(names);
  for(const name of names.slice(0,-1))assert.notEqual(after[name],before[name],name);
  assert.equal(after['still.html'],before['still.html']);
  assert.deepEqual(await f.look(names),after);
  await writeFile(f.file('added.js'),'let x=2;');
  assert.notEqual((await f.look(names))['adds.html'],after['adds.html'],'a newly added reference is followed');
});

test('a replacement with the same size and time is still noticed',async t=>{
  const f=await fixture(t,{'a.html':'<script src="a.js"></script>','a.js':'let a=1;'}),when=new Date(2026,0,1);
  await utimes(f.file('a.js'),when,when);await rest();
  const before=await f.look(['a.html']),{mtimeMs}=await stat(f.file('a.js'));
  await writeFile(f.file('next'),'let a=2;');await utimes(f.file('next'),when,when);await rename(f.file('next'),f.file('a.js'));
  assert.equal((await stat(f.file('a.js'))).mtimeMs,mtimeMs);
  assert.notEqual((await f.look(['a.html']))['a.html'],before['a.html']);
});

test('roots, hidden folders and links are judged on every look, remembered or not',async t=>{
  const f=await fixture(t,{'direct.html':'<p>x</p>','page.html':'<script src="lib/a.js"></script>','hidden.html':'<script src=".secret/a.js"></script>','lib/a.js':'1','.secret/a.js':'1'});
  const outside=path.join(f.root,'outside');await mkdir(outside);await writeFile(path.join(outside,'a.js'),'1');await rest();
  const before=await f.look(['page.html','direct.html','hidden.html']);
  // The page's folder becomes a link out of the root, then into a hidden folder.
  await rename(f.file('lib'),f.file('lib-kept'));await symlink(outside,f.file('lib'));
  const reads=await countReads(f.work,async()=>{const left=await f.look(['page.html']);assert.notEqual(left['page.html'],before['page.html']);
    await writeFile(path.join(outside,'a.js'),'changed outside');assert.deepEqual(await f.look(['page.html']),left,'nothing outside the root counts');});
  assert.ok(!reads.includes('a.js'),'a file outside the root is never read');
  await unlink(f.file('lib'));await symlink(f.file('.secret'),f.file('lib'));const hidden=await f.look(['page.html']);
  await writeFile(f.file('.secret/a.js'),'changed');assert.deepEqual(await f.look(['page.html']),hidden,'nothing in a hidden folder counts');
  assert.equal((await f.look(['hidden.html']))['hidden.html'],before['hidden.html']);
  // The Tinka's own file: a link out of the root, and a root that is no longer registered.
  await writeFile(path.join(outside,'direct.html'),'<p>x</p>');await unlink(f.file('direct.html'));await symlink(path.join(outside,'direct.html'),f.file('direct.html'));
  assert.equal((await f.look(['direct.html']))['direct.html'],null);
  assert.equal((await f.look(['page.html'],'other'))['page.html'],null);
  delete f.roots.work;assert.equal((await f.look(['page.html']))['page.html'],null);
});

test('a look takes no workspace lock and writes nothing',async t=>{
  const f=await fixture(t,{'a.html':'<p>x</p>','b.png':'b'}),metadata=path.join(f.root,'boards/.tinka');
  // Held by a live process: anything that needs the lock waits five seconds, then fails.
  await mkdir(path.join(metadata,'.mutation-lock'));await writeFile(path.join(metadata,'.mutation-lock/owner.json'),JSON.stringify({pid:process.pid,token:'held'}));
  const list=async()=>(await readdir(f.root,{recursive:true})).sort(),before=await list(),start=Date.now();
  const found=await f.look(['a.html','b.png']);
  assert.ok(found['a.html']&&found['b.png']);assert.ok(Date.now()-start<2000);
  assert.deepEqual(await list(),before);
});

test('a link moved while its file is being read never leaves the wrong picture remembered',async t=>{
  const f=await fixture(t,{'p.html':'<script src="link.js"></script>','a.js':'let a=1;','b.js':'let b=22;'});rest();
  const link=f.file('link.js'),point=async name=>{await rm(link,{force:true});await symlink(name,link);};
  await point('a.js');
  // The link moves right after its first file was looked up and measured.
  let moved=false;
  await during('stat',original=>async(target,...rest)=>{
    const details=await original(target,...rest);
    if(!moved&&path.basename(String(target))==='a.js'){moved=true;await point('b.js');}
    return details;
  },()=>f.look(['p.html']));
  assert.ok(moved);await point('a.js');
  // The same folder under another name has nothing remembered: that is the true value.
  f.roots.fresh={...f.roots.work};
  assert.equal((await f.look(['p.html']))['p.html'],(await f.look(['p.html'],'fresh'))['p.html']);
});

test('a file written less than two seconds ago is read again',async t=>{
  const f=await fixture(t,{'new.html':'<p>new</p>'}),reads=()=>countReads(f.work,()=>f.look(['new.html']));
  at(0);await reads();assert.ok((await reads()).includes('new.html'),'still fresh');
  rest();await reads();assert.deepEqual(await reads(),[],'at rest');
});

test('a same-size edit in place is noticed even when its modified time is put back',async t=>{
  const f=await fixture(t,{'a.html':'<script src="a.js"></script>','a.js':'let a=1;'}),when=new Date(2026,0,1);
  await utimes(f.file('a.js'),when,when);rest();
  const before=await f.look(['a.html']),old=await stat(f.file('a.js'));
  await writeFile(f.file('a.js'),'let a=2;');await utimes(f.file('a.js'),when,when);
  const now=await stat(f.file('a.js'));assert.deepEqual([now.ino,now.size,now.mtimeMs],[old.ino,old.size,old.mtimeMs]);
  assert.notEqual((await f.look(['a.html']))['a.html'],before['a.html']);
});

test('what is remembered stays within its limit, oldest first',async t=>{
  // One small page with long references, seen through many root names, fills the memory.
  const folder='d'.repeat(200),names=Array.from({length:64},(_,i)=>`${folder}/${folder}/${folder}/${folder}/${i}.png`);
  const f=await fixture(t,{'p.html':names.map(name=>`<img src="${name}">`).join('')});rest();
  const ids=Array.from({length:360},(_,i)=>`r${i}`);for(const id of ids)f.roots[id]={...f.roots.work};
  const reads=id=>countReads(f.work,()=>f.look(['p.html'],id));
  assert.ok((await reads('r0')).length);assert.deepEqual(await reads('r0'),[]);
  const tiles=ids.map(id=>({id,kind:'html',resource:{rootId:id,path:'p.html'}}));
  await coverRevisions(f.config,{board:{tiles}},f.roots);
  assert.deepEqual(await reads('r359'),[],'the newest is kept');
  assert.ok((await reads('r0')).length,'the oldest made room');
});
