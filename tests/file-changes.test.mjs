// Dates of the files behind a Tinka, and when a file time is only a copy's time.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {applyOperation} from '../lib/workspace.mjs';
import {discoveryCatalog} from '../lib/discovery.mjs';
import {fileDates} from '../lib/file-changes.mjs';
import {changeDates} from '../lib/recent.mjs';

const at=day=>new Date(`2026-0${day}-01T12:00:00.000Z`);
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-file-changes-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const boards=path.join(root,'boards'),store=path.join(boards,'.tinka'),config={boardsRoot:boards,workspaceRoot:store,configPath:path.join(root,'c.json')};await mkdir(boards);
  const put=async(name,text,time)=>{const file=path.join(boards,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,text);if(time)await utimes(file,time,time);};
  const op=(type,data)=>applyOperation(config,{type,...data});
  await op('updateWorkspace',{patch:{resourceRoots:{files:{path:'..'}}}});
  const html=(boardId,id,file,extra={})=>op('createItem',{boardId,item:{id,title:id,content:{kind:'html',resource:{rootId:'files',path:file}},...extra}});
  const dates=async()=>{const {metadata,index}=await discoveryCatalog(config);return (await fileDates(config,metadata.resourceRoots,index)).dates;};
  const day=async id=>{const date=(await dates()).get(id);return date?new Date(date.at).toISOString().slice(0,10):null;};
  return {boards,store,config,put,op,html,dates,day};
}

test('a page is as new as anything it loads: scripts, styles, images, imports and its version family',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});
  await f.put('one/index.html','<link rel="stylesheet" href="s.css"><script type="module" src="./m.js?v=2"></script><a href="other.html">x</a><img src="https://example.com/x.png">',at(1));
  await f.put('one/s.css','body{background:url(bg.png)}',at(1));await f.put('one/m.js','import {x} from "./deep.js"',at(1));
  await f.put('one/deep.js','export const x=1',at(1));await f.put('one/bg.png','p',at(1));await f.put('one/other.html','linked, not loaded',at(9));
  await f.html('A','one','one/index.html');assert.equal(await f.day('one'),'2026-01-01');
  for(const [name,month] of [['one/s.css',2],['one/bg.png',3],['one/m.js',4],['one/deep.js',5]]){await utimes(path.join(f.boards,name),at(month),at(month));assert.equal(await f.day('one'),`2026-0${month}-01`,name);}
  await f.put('two/card-v1.html','<p>',at(1));await f.put('two/card-v2.html','<p>',at(6));await f.put('two/cardx-v3.html','<p>',at(7));
  await f.html('A','two','two/card-v1.html');assert.equal(await f.day('two'),'2026-06-01');
  await f.put('three/a.html','<p>',at(1));await f.put('three/shot.png','p',at(4));
  await f.html('A','three','three/a.html',{preview:{resource:{rootId:'files',path:'three/shot.png'}}});assert.equal(await f.day('three'),'2026-04-01');
});

test('a library is a file whose Tinkas have no board in common',async t=>{
  const f=await fixture(t);for(const id of ['A','B'])await f.op('createBoard',{id,title:id});
  await f.put('lib.js','1',at(5));await f.put('own.js','1',at(4));
  await f.put('a.html','<script src="lib.js"></script><script src="own.js"></script>',at(1));await f.put('b.html','<script src="lib.js"></script>',at(1));
  await f.html('A','a','a.html');assert.equal(await f.day('a'),'2026-05-01');
  await f.op('reference',{itemIds:['a'],targetBoardId:'B'});assert.equal(await f.day('a'),'2026-05-01','one Tinka on two boards still owns its script');
  await f.html('B','b','b.html');assert.equal(await f.day('a'),'2026-05-01','a and b share board B');
  await f.op('createBoard',{id:'C',title:'C'});await f.html('C','c','b.html');
  assert.equal(await f.day('a'),'2026-04-01','a and c share none, so lib.js counts for nobody');assert.equal(await f.day('b'),'2026-01-01');
});

test('after a clone, copy or pull, file times from that moment are not evidence',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});await f.put('a.html','<p>',at(1));await f.put('b.html','<p>',at(1));
  await f.html('A','a','a.html');await f.html('A','b','b.html');
  const recorded=(await changeDates(f.config,await discoveryCatalog(f.config))).items.get('a');
  // Everything arrives again ten minutes later: metadata files and resources alike.
  const pulled=new Date(Date.now()-600e3),old=path.join(f.store,'items');
  const all=async()=>{for(const dir of [old,path.join(f.store,'boards')])for(const name of await readdir(dir))await utimes(path.join(dir,name),pulled,pulled);};
  await all();for(const name of ['a.html','b.html'])await utimes(path.join(f.boards,name),pulled,pulled);
  assert.equal(await f.day('a'),null);
  const after=(await changeDates(f.config,await discoveryCatalog(f.config))).items.get('a');assert.deepEqual(after,recorded);
  // Tinka then rewrites every document; the pull is remembered.
  for(const itemId of ['a','b'])await f.op('review',{itemId,patch:{star:true}});await f.op('updateBoard',{boardId:'A',patch:{background:{color:'#eeeeee'}}});
  const owner=(await discoveryCatalog(f.config)).index.boards.A.ownerItemId;await f.op('review',{itemId:owner,patch:{star:true}});
  assert.equal(await f.day('a'),null);
  // A real edit afterwards counts.
  const edited=new Date(Date.now()-60e3);await utimes(path.join(f.boards,'a.html'),edited,edited);
  assert.equal(Math.round((await f.dates()).get('a').at),edited.getTime());
  const future=new Date(Date.now()+864e5);await utimes(path.join(f.boards,'b.html'),future,future);assert.equal(await f.day('b'),null);
});

test('a page cannot stall the reader, whatever it repeats',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});await f.put('late.css','x',at(6));await f.put('p.html','<p>',at(1));await f.html('A','p','p.html');
  const {metadata,index}=await discoveryCatalog(f.config);let turn=0;
  // This process's own processor time, best of three: other work on the machine hardly counts.
  const cost=async(repeat,size)=>{
    let best=Infinity;
    for(let run=0;run<3;run++){
      await f.put('p.html',`<link href="late.css">${repeat(size)}`,new Date(at(1).getTime()+1000*++turn)); // A new time, so it is read again.
      const before=process.cpuUsage(),{dates}=await fileDates(f.config,metadata.resourceRoots,index),used=process.cpuUsage(before);
      assert.equal(new Date(dates.get('p').at).getUTCMonth(),5,'the stylesheet that comes first is still found');
      best=Math.min(best,(used.user+used.system)/1000);
    }
    return best;
  };
  const filled=text=>size=>text.repeat(Math.ceil(size/text.length)),spaced=text=>size=>text+' '.repeat(size);
  const pages={anchors:filled('<a '),named:filled('<a x'),quotes:filled('src="'),urls:filled('url('),from:spaced('from'),call:spaced('import ('),src:spaced('src='),url:spaced('url(')};
  // Eight times the page may cost about eight times as much; growth with the square costs 64 times.
  for(const [name,repeat] of Object.entries(pages)){
    const small=await cost(repeat,10000),large=await cost(repeat,80000);
    assert.ok(large<24*Math.max(small,5),`${name}: ${small.toFixed(1)} ms for 10 KB, ${large.toFixed(1)} ms for 80 KB`);
  }
  await f.put('import.html','<script type="module">import ( "./late.css" );import x from   "./x.js"</script>',at(1));await f.html('A','import','import.html');assert.equal(await f.day('import'),'2026-06-01');
});

test('links that lead outside the project folder, or into hidden folders, are not followed',async t=>{
  const f=await fixture(t),outside=await mkdtemp(path.join(os.tmpdir(),'tinka-outside-'));t.after(()=>rm(outside,{recursive:true,force:true}));
  await f.op('createBoard',{id:'A',title:'A'});
  await writeFile(path.join(outside,'s.css'),'x');await utimes(path.join(outside,'s.css'),at(8),at(8));
  await f.put('real/s.css','x',at(3));await f.put('.hidden/s.css','x',at(9));
  await symlink(outside,path.join(f.boards,'folder'));await symlink(path.join(outside,'s.css'),path.join(f.boards,'file.css'));
  await symlink(path.join(f.boards,'real'),path.join(f.boards,'inside'));await symlink(path.join(f.boards,'.hidden'),path.join(f.boards,'shown'));
  for(const [id,href,expected] of [['folder','folder/s.css','2026-01-01'],['file','file.css','2026-01-01'],['hidden','shown/s.css','2026-01-01'],['inside','inside/s.css','2026-03-01']]){
    await f.put(`${id}.html`,`<link rel="stylesheet" href="${href}">`,at(1));await f.html('A',id,`${id}.html`);assert.equal(await f.day(id),expected,id);
  }
});

test('more than 128 numbered files are not one version family',async t=>{
  const f=await fixture(t);await f.op('createBoard',{id:'A',title:'A'});
  for(const [folder,count] of [['few',128],['many',129]]){
    await f.put(`${folder}/p-v1.html`,'<p>',at(1));for(let i=2;i<=count;i++)await f.put(`${folder}/p-v${i}.html`,'<p>',at(5));
    await f.html('A',folder,`${folder}/p-v1.html`);
  }
  assert.equal(await f.day('few'),'2026-05-01');assert.equal(await f.day('many'),'2026-01-01');
});
