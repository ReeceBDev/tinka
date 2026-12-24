// Project folders are registered with the Tinka command, not over the web. And which
// files a document save writes to.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {loadConfig} from '../lib/config.mjs';
import {main} from '../cli.mjs';
import {listen,closeAppServer} from '../server.mjs';
import {applyOperation,getBoardSnapshot,readWorkspace} from '../lib/workspace.mjs';
import {structuralBaseline} from '../public/structural-guard.js';

const PDF='%PDF-1.7\nfixture\n%%EOF';
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-web-request-'));
  const boards=path.join(root,'boards'),configPath=path.join(root,'config.json');
  for(const folder of ['boards','work','other'])await mkdir(path.join(root,folder));
  await main(['init','--config',configPath,'--boards',boards,'--label','Web fixture']);
  await writeFile(path.join(root,'other','page.txt'),'other');await writeFile(path.join(root,'work','page.txt'),'work');
  const config=await loadConfig(configPath);
  await applyOperation(config,{type:'createBoard',id:'ideas',title:'Ideas'});
  await main(['workspace','op','--config',configPath,'--json',JSON.stringify({type:'updateWorkspace',patch:{resourceRoots:{work:{path:'../../work'}}}})]);
  const server=await listen(config,{port:0}),base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await closeAppServer(server);await rm(root,{recursive:true,force:true});});
  const headers={'x-tinka-workspace':config.workspaceId};
  const send=(method,route,body)=>fetch(base+route,{method,headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)});
  const roots=async()=>(await readWorkspace(config)).resourceRoots;
  return {root,config,configPath,base,headers,send,roots};
}
const added={added:{path:'../../other'}},changed={work:{path:'../../other'}};
// A new folder and a changed one: refused with the command to use, and nothing is different afterwards.
async function refusesFolders(f,attempt){
  const before=await readWorkspace(f.config);
  for(const resourceRoots of [added,changed]){
    const response=await attempt(resourceRoots),answer=await response.json();
    assert.equal(response.status,403,JSON.stringify(answer));
    assert.match(answer.error,/^Folders cannot be registered over the web\. Register the folder with the Tinka command: node .*cli\.mjs' tools call workspace\.update --config /);
  }
  assert.deepEqual(await readWorkspace(f.config),before);
  assert.equal((await fetch(`${f.base}/resources/added/page.txt`)).status,404);
  assert.equal(await (await fetch(`${f.base}/resources/work/page.txt`)).text(),'work');
}

test('an operation leaves the registered folders as they are',async t=>{
  const f=await fixture(t);
  await refusesFolders(f,resourceRoots=>f.send('POST','/api/operations',{type:'updateWorkspace',patch:{resourceRoots}}));
});
test('an operation with a Home change leaves the registered folders as they are',async t=>{
  const f=await fixture(t);
  await refusesFolders(f,resourceRoots=>f.send('POST','/api/operations',{type:'updateWorkspace',operationId:'home-and-folder',patch:{homeBoardIds:[],resourceRoots}}));
});
test('the workspace.update tool leaves the registered folders as they are',async t=>{
  const f=await fixture(t);
  await refusesFolders(f,resourceRoots=>f.send('POST','/api/tools/call',{name:'workspace.update',arguments:{patch:{resourceRoots}}}));
});
test('the workspace.apply tool leaves the registered folders as they are',async t=>{
  const f=await fixture(t);
  await refusesFolders(f,resourceRoots=>f.send('POST','/api/tools/call',{name:'workspace.apply',arguments:{operation:{type:'updateWorkspace',patch:{resourceRoots}}}}));
});

test('guarded writes, paste, review, restore, documents, imports and migration leave the folders alone',async t=>{
  const f=await fixture(t),snapshot=await getBoardSnapshot(f.config,'ideas'),before=await f.roots();
  const context={...snapshot,boards:{ideas:snapshot}},paste={type:'pastePlacements',targetBoardId:'ideas',targetPosition:{x:0,y:0}};
  const operation={type:'updateWorkspace',patch:{resourceRoots:added}},baseline=structuralBaseline({type:'importFiles',targetBoardId:'ideas'},context);
  const clipboard={version:1,workspaceId:snapshot.workspaceId,items:{},boards:{},placements:[],resourceRoots:added,metadata:{resourceRoots:added}};
  for(const [route,body,method='POST'] of [
    ['/api/operations',{type:'guarded',operationId:'guarded-folder',operation,baseline}],
    ['/api/tools/call',{name:'workspace.guarded',arguments:{operationId:'guarded-tool',operation,baseline}}],
    ['/api/tools/call',{name:'workspace.apply',arguments:{operation:{type:'guarded',operationId:'guarded-apply',operation,baseline}}}],
    ['/api/operations',{...paste,clipboard}],
    ['/api/operations',{type:'restoreMovement',history:{version:1,workspaceId:snapshot.workspaceId,boards:[{id:'ideas'}],metadata:{resourceRoots:added},signature:'0'.repeat(64)}}],
    [`/api/items/${snapshot.ownerItemId}/review`,{patch:{note:'x',resourceRoots:added}},'PATCH'],
    ['/api/documents',{workspaceId:snapshot.workspaceId,targetBoardId:'ideas',targetPosition:{x:0,y:0},expectedRevision:snapshot.revision,operationId:'folder-document',resourceRoots:added}],
    ['/api/workspace/migrate',{dryRun:true,resourceRoots:added}],
  ]){
    const response=await f.send(method,route,body);await response.arrayBuffer();
    assert.deepEqual(await f.roots(),before,`${route} ${body.type||body.name||''} (${response.status})`);
  }
  // Tinka's own two folders are still added when they are first needed, always at the same place.
  const {revision}=await readWorkspace(f.config),form=new FormData();
  form.append('metadata',JSON.stringify({workspaceId:snapshot.workspaceId,targetBoardId:'ideas',targetPosition:{x:0,y:0},expectedRevision:revision,operationId:'first-file'}));
  form.append('files',new Blob([PDF]),'one.pdf');
  const imported=await fetch(`${f.base}/api/imports`,{method:'POST',headers:f.headers,body:form});
  assert.equal(imported.status,200,await imported.clone().text());
  assert.deepEqual(await f.roots(),{...before,imports:{path:'../imports'}});
});

test('Home saves its boards and layout over the web',async t=>{
  const f=await fixture(t),homeLayout={ideas:{x:10,y:20,width:300,height:200}};
  for(const patch of [{homeLayout},{homeBoardIds:['ideas']}]){
    const response=await f.send('POST','/api/operations',{type:'updateWorkspace',patch});
    assert.equal(response.status,200,await response.clone().text());
  }
  const tool=await f.send('POST','/api/tools/call',{name:'workspace.update',arguments:{patch:{homeBoardIds:['ideas']}}});
  assert.equal(tool.status,200,await tool.clone().text());
  const workspace=await readWorkspace(f.config);
  assert.deepEqual(workspace.homeLayout,homeLayout);assert.deepEqual(workspace.homeBoardIds,['ideas']);
});

test('the Tinka command registers and changes a folder while the server runs',async t=>{
  const f=await fixture(t);
  await main(['workspace','op','--config',f.configPath,'--json',JSON.stringify({type:'updateWorkspace',patch:{resourceRoots:added}})]);
  assert.equal(await (await fetch(`${f.base}/resources/added/page.txt`)).text(),'other');
  await main(['tools','call','workspace.update','--config',f.configPath,'--json',JSON.stringify({patch:{resourceRoots:changed}})]);
  assert.equal(await (await fetch(`${f.base}/resources/work/page.txt`)).text(),'other');
});

async function document(f,file,text){
  if(text!==undefined)await writeFile(path.join(f.root,'work',file),text);
  const {result}=await applyOperation(f.config,{type:'createItem',boardId:'ideas',item:{title:file,content:{kind:'markdown',resource:{rootId:'work',path:file}}}});
  return result.itemId;
}
for(const [name,file,link] of [['a script','tool.mjs'],['a JSON file','data.json'],['a file without an ending','Makefile'],
  ['a link named .md to a script','tool.mjs','linked.md'],['a file with .md only inside its name','notes.md.js']])
  test(`a document save leaves ${name} as it is`,async t=>{
    const f=await fixture(t),bytes='const kept = true;\n';
    await writeFile(path.join(f.root,'work',file),bytes);
    if(link)await symlink(path.join(f.root,'work',file),path.join(f.root,'work',link));
    const id=await document(f,link||file),shown=await fetch(`${f.base}/resources/work/${link||file}`);
    assert.equal(await shown.text(),bytes);
    const response=await f.send('PUT',`/api/documents/${id}`,{text:'# Replaced\n'}),answer=await response.json();
    assert.equal(await readFile(path.join(f.root,'work',file),'utf8'),bytes);
    assert.equal(response.status,403);assert.match(answer.error,/Only \.md and \.markdown files/);
  });
test('a document save writes to .md and .markdown files, also through a link',async t=>{
  const f=await fixture(t);
  for(const file of ['notes.md','LONG.MARKDOWN','Upper.MD']){
    const response=await f.send('PUT',`/api/documents/${await document(f,file,'# Before\n')}`,{text:'# After\n'});
    assert.equal(response.status,200,await response.clone().text());
    assert.equal(await readFile(path.join(f.root,'work',file),'utf8'),'# After\n');
  }
  await symlink(path.join(f.root,'work','notes.md'),path.join(f.root,'work','latest'));
  const response=await f.send('PUT',`/api/documents/${await document(f,'latest')}`,{text:'# Through\n'});
  assert.equal(response.status,200,await response.clone().text());
  assert.equal(await readFile(path.join(f.root,'work','notes.md'),'utf8'),'# Through\n');
});
