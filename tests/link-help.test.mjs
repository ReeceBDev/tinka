import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {listen} from '../server.mjs';
import {callTool} from '../lib/tools.mjs';
import {findLinks} from '../lib/find-link.mjs';
import {claudeNotice} from '../lib/project.mjs';

async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-link-')),configPath=path.join(root,'config.json');
  await main(['init','--config',configPath,'--boards',path.join(root,'boards'),'--label','Links']);
  await main(['workspace','init','--config',configPath,'--apply']);
  await mkdir(path.join(root,'my work/shots'),{recursive:true});
  for(const name of ['sign-v01.html','sign-v02.html','shots/phone.png'])await writeFile(path.join(root,'my work',name),'x');
  await writeFile(path.join(root,'alone.png'),'x');
  const server=await listen(await loadConfig(configPath),{port:0,persist:true});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});});
  const config=await loadConfig(configPath),url=`http://127.0.0.1:${server.address().port}/`;
  const call=(name,input)=>callTool(config,name,input);
  await call('workspace.update',{patch:{resourceRoots:{work:{path:'../../my work'}}}});
  await call('board.create',{id:'signs',title:'Signs'});
  const sign=await call('item.create',{boardId:'signs',item:{id:'sign',title:'Entrance [A]',content:{kind:'html',resource:{rootId:'work',path:'sign-v01.html'}}}});
  await call('board.create',{id:'inside',title:'Old signs',parentBoardId:'signs'});
  return {root,config,url,call,sign,link:(...targets)=>findLinks(config,targets,{running:async()=>({url})}),work:name=>path.join(root,'my work',name)};
}

test('link finds anything on a board by file, version, title, ID or older link',async t=>{
  const f=await fixture(t),own=`[Entrance \\[A\\]](${f.sign.link})`;
  for(const target of [f.work('sign-v01.html'),f.work('sign-v02.html'),'entrance [a]','entrance','sign','sign-v01.html',f.sign.result.placementIds[0],f.sign.link])assert.equal(await f.link(target),own,target);
  assert.equal(await f.link('Old signs'),`[Old signs](${f.url}boards/inside/)`);
  // A file in a folder named like a board is still that file.
  await mkdir(path.join(f.root,'my work/boards/inside'),{recursive:true});await writeFile(f.work('boards/inside/plan.html'),'x');
  const plan=await f.call('item.create',{boardId:'signs',item:{title:'Plan',content:{kind:'html',resource:{rootId:'work',path:'boards/inside/plan.html'}}}});
  assert.equal(await f.link(f.work('boards/inside/plan.html')),`[Plan](${plan.link})`);
  for(const target of [`${f.url}boards/inside/`,'/boards/inside/'])assert.equal(await f.link(target),`[Old signs](${f.url}boards/inside/)`);
  await assert.rejects(f.link(path.join(f.root,'alone.png')),/^Error: Not on a board\. Add it/);
  await assert.rejects(f.link(f.work('shots/phone.png')),error=>error.message.startsWith('Not on a board itself.')&&error.message.endsWith(own));
  const mixed=await f.link('sign','nothing like it');
  assert(mixed.includes(own)&&mixed.includes('nothing like it:\nNot on a board.'));
  await assert.rejects(findLinks(f.config,['sign'],{running:async()=>null}),/not running/);
  await f.call('workspace.apply',{operation:{type:'archiveItem',itemIds:['sign'],archived:true}});
  await assert.rejects(f.link('sign'),/Not on a board/);
});

test('searches and reads carry the link; a closed board opens as a board',async t=>{
  const f=await fixture(t),inside=`${f.url}boards/inside/`;
  const {results}=await f.call('workspace.search',{limit:50});
  const by=id=>results.find(row=>row.id===id)?.link;
  assert.equal(by('sign'),f.sign.link);
  assert.equal(by('inside'),inside);
  assert(results.every(row=>row.url),'the app still gets its own url');
  assert.equal((await f.call('workspace.search',{query:'entrance',view:'list'})).results[0].link,f.sign.link);
  assert.equal((await f.call('item.get',{itemId:'sign'})).link,f.sign.link);
  const board=await f.call('board.get',{boardId:'inside'});
  assert.equal(board.link,inside);
  const owner=board.ownerItemId??board.board?.ownerItemId;
  assert.equal((await f.call('item.update',{itemId:owner,patch:{description:'Kept'}})).link,inside);
  const stopped=await callTool({...f.config,port:1},'workspace.search',{query:'entrance'});
  assert.equal(stopped.results[0].link,undefined);
  assert.match(stopped.results[0].linkPath,/^\/boards\/signs\/#items\//);
  assert.match(stopped.startCommand,/ start --config /);
});

test('a CLAUDE.md that hides AGENTS.md is reported with the line to add',async t=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-claude-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const put=async(name,text)=>{await mkdir(path.dirname(path.join(root,name)),{recursive:true});await writeFile(path.join(root,name),text);};
  await put('AGENTS.md','# Rules');
  assert.equal(await claudeNotice(root),'');
  await put('CLAUDE.md','# Mine\n\nRead `@AGENTS.md`.\n');
  assert.equal(await claudeNotice(root),"Claude Code can't see this project's Tinka instructions, because CLAUDE.md doesn't include AGENTS.md. To fix it, add this line to CLAUDE.md: `@AGENTS.md`");
  await put('CLAUDE.md','# Mine\n@notes/rules.md\n');await put('notes/rules.md','See @../AGENTS.md');
  assert.equal(await claudeNotice(root),'');
  await rm(path.join(root,'CLAUDE.md'));await put('.claude/CLAUDE.md','# Mine');
  assert.match(await claudeNotice(root),/to \.claude\/CLAUDE\.md: `@\.\.\/AGENTS\.md`$/);
  await rm(path.join(root,'.claude'),{recursive:true});await symlink('AGENTS.md',path.join(root,'CLAUDE.md'));
  assert.equal(await claudeNotice(root),'');
});
