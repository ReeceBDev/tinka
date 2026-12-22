import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,rename,rm,stat,utimes,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {buildWorkspaceLiveState} from '../lib/live.mjs';
import {applyOperation} from '../lib/workspace.mjs';

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-live-stamps-')),configPath=path.join(root,'config.json'),assets=path.join(root,'assets');
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(assets,'renders'),{recursive:true});await mkdir(path.join(assets,'page'));
  await main(['init','--config',configPath,'--boards',path.join(root,'boards'),'--label','Live stamps fixture']);
  await main(['workspace','init','--config',configPath,'--apply']);
  const config=await loadConfig(configPath),op=operation=>applyOperation(config,operation);
  await op({type:'createBoard',id:'ideas',title:'Ideas'});
  await op({type:'updateWorkspace',patch:{resourceRoots:{assets:{path:path.relative(config.workspaceRoot,assets)}}}});
  const file=relative=>path.join(assets,relative);
  const live=memo=>buildWorkspaceLiveState(config,'ideas',{memo});
  return {config,op,file,live};
}
// Same size, mtime moved explicitly: coarse filesystem clocks cannot hide an edit.
async function rewrite(file,text,seconds){await writeFile(file,text);const when=new Date(Date.UTC(2026,0,1,0,0,seconds));await utimes(file,when,when);}

test('an image item is stamped by its own file, not by what shares its folder',async t=>{
  const f=await fixture(t);
  await writeFile(f.file('renders/shot.png'),'image-one');await writeFile(f.file('renders/frame-0001.bin'),'working');
  await writeFile(f.file('renders/other.png'),'image-two');
  await f.op({type:'createItem',boardId:'ideas',item:{id:'shot',title:'Shot',content:{kind:'image',resource:{rootId:'assets',path:'renders/shot.png'}}}});
  await f.op({type:'createItem',boardId:'ideas',item:{id:'other',title:'Other',content:{kind:'video',resource:{rootId:'assets',path:'renders/other.png'}}}});
  const first=await f.live();
  await writeFile(f.file('renders/frame-0002.bin'),'a new frame');await rewrite(f.file('renders/frame-0001.bin'),'WORKING',10);
  const unrelated=await f.live();
  assert.equal(unrelated.items.shot.revision,first.items.shot.revision);
  assert.equal(unrelated.items.other.revision,first.items.other.revision);
  assert.equal(unrelated.revision,first.revision);
  await rewrite(f.file('renders/shot.png'),'IMAGE-ONE',20);
  const edited=await f.live();
  assert.notEqual(edited.items.shot.revision,first.items.shot.revision);
  assert.equal(edited.items.other.revision,first.items.other.revision);
  // An atomic replace with identical size and mtime is still a new file.
  const {mtime}=await stat(f.file('renders/shot.png'));
  await writeFile(f.file('renders/next.tmp'),'image-1ne');await utimes(f.file('renders/next.tmp'),mtime,mtime);await rename(f.file('renders/next.tmp'),f.file('renders/shot.png'));
  assert.notEqual((await f.live()).items.shot.revision,edited.items.shot.revision);
  await rm(f.file('renders/shot.png'));
  const missing=await f.live();
  assert.notEqual(missing.items.shot.revision,edited.items.shot.revision);
  assert.equal((await f.live()).items.shot.revision,missing.items.shot.revision);
});

test('a page item still follows the relative assets beside it',async t=>{
  const f=await fixture(t);
  await writeFile(f.file('page/index.html'),'<link href="style.css" rel="stylesheet">');await rewrite(f.file('page/style.css'),'h1 { color: navy; }',0);
  await writeFile(f.file('page/notes.md'),'![x](figure.png)');await writeFile(f.file('page/figure.png'),'figure');
  await f.op({type:'createItem',boardId:'ideas',item:{id:'page',title:'Page',content:{kind:'html',resource:{rootId:'assets',path:'page/index.html'}}}});
  await f.op({type:'createItem',boardId:'ideas',item:{id:'notes',title:'Notes',content:{kind:'markdown',resource:{rootId:'assets',path:'page/notes.md'}}}});
  const first=await f.live();
  await rewrite(f.file('page/style.css'),'h1 { color: teal; }',30);
  const styled=await f.live();
  assert.notEqual(styled.items.page.revision,first.items.page.revision);
  await rewrite(f.file('page/figure.png'),'FIGURE',40);
  assert.notEqual((await f.live()).items.notes.revision,styled.items.notes.revision);
});

test('a version stack keeps sibling-stable stamps and a flush memo scans each folder once',async t=>{
  const f=await fixture(t);
  await writeFile(f.file('page/Story-v01.html'),'<h1>One</h1>');await writeFile(f.file('page/design.css'),'h1 { color: navy; }');await writeFile(f.file('page/still.png'),'still');
  await f.op({type:'createItem',boardId:'ideas',item:{id:'story',title:'Story',content:{kind:'html',resource:{rootId:'assets',path:'page/Story-v01.html'}},preview:{resource:{rootId:'assets',path:'page/still.png'}}}});
  await f.op({type:'createItem',boardId:'ideas',item:{id:'still',title:'Still',content:{kind:'image',resource:{rootId:'assets',path:'page/still.png'}}}});
  const memo=new Map(),first=await f.live(memo);
  assert.deepEqual(Object.keys(first.items.story.versionRevisions),['file-v1']);
  await f.live(memo);
  // The shell, the stack's folder (siblings omitted) and still.png, shared by both items and both builds.
  assert.equal(memo.size,3);
  await writeFile(f.file('page/Story-v02.html'),'<h1>Two</h1>');
  const added=await f.live();
  assert.equal(added.items.story.versionRevisions['file-v1'],first.items.story.versionRevisions['file-v1']);
  assert.equal(added.items.still.revision,first.items.still.revision);
  await rewrite(f.file('page/design.css'),'h1 { color: teal; }',50);
  const styled=await f.live();
  assert.notEqual(styled.items.story.versionRevisions['file-v1'],added.items.story.versionRevisions['file-v1']);
  assert.equal(styled.items.still.revision,first.items.still.revision);
});

test('an SVG posted as a page follows the stylesheet beside it',async t=>{
  const f=await fixture(t);
  await writeFile(f.file('page/chart.svg'),'<?xml-stylesheet href="chart.css"?><svg xmlns="http://www.w3.org/2000/svg"/>');await rewrite(f.file('page/chart.css'),'rect { fill: navy; }',0);
  await f.op({type:'createItem',boardId:'ideas',item:{id:'chart',title:'Chart',content:{kind:'html',resource:{rootId:'assets',path:'page/chart.svg'}}}});
  const first=await f.live();
  await rewrite(f.file('page/chart.css'),'rect { fill: teal; }',30);
  assert.notEqual((await f.live()).items.chart.revision,first.items.chart.revision);
});

test('a same-size edit in place changes a live stamp even when its modified time is put back',async t=>{
  const f=await fixture(t);
  await rewrite(f.file('renders/shot.png'),'image-one',10);await rewrite(f.file('page/index.html'),'<h1>One</h1>',10);
  await f.op({type:'createItem',boardId:'ideas',item:{id:'shot',title:'Shot',content:{kind:'image',resource:{rootId:'assets',path:'renders/shot.png'}}}});
  await f.op({type:'createItem',boardId:'ideas',item:{id:'page',title:'Page',content:{kind:'html',resource:{rootId:'assets',path:'page/index.html'}}}});
  const first=await f.live();
  await rewrite(f.file('renders/shot.png'),'IMAGE-ONE',10);await rewrite(f.file('page/index.html'),'<h1>Two</h1>',10);
  const edited=await f.live();
  assert.notEqual(edited.items.shot.revision,first.items.shot.revision);
  assert.notEqual(edited.items.page.revision,first.items.page.revision);
});
