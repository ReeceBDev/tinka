import test from 'node:test';
import assert from 'node:assert/strict';
import {areaOf,choosePages,chooseReturning,overlaps,pictureWidth} from '../public/drawn-cards.js';
import {moves,outsideFiles,pictureFile,pictureSource,createPictureService,picturesRoot} from '../lib/pictures.mjs';
import {mkdtemp,mkdir,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {main} from '../cli.mjs';
import os from 'node:os';
import path from 'node:path';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation} from '../lib/workspace.mjs';

const view={x:-1000,y:-500,zoom:.5,width:1000,height:800};
test('the area in view follows pan and zoom, with a margin around it',()=>{
  assert.deepEqual(areaOf(view),{left:2000,top:1000,right:4000,bottom:2600});
  const wide=areaOf(view,.5);assert.equal(wide.left,1000);assert.equal(wide.bottom,3400);
  assert.equal(overlaps({x:3990,y:1100,width:50,height:50},areaOf(view)),true);
  assert.equal(overlaps({x:4000,y:1100,width:50,height:50},areaOf(view)),false);
});
test('pages run only when large enough, nearest the middle, and never more than twelve',()=>{
  const card=(x,width,live=false)=>({x,y:1500,width,height:300,live});
  assert.equal(choosePages([card(2500,520)],view).size,0,'260 px on screen is a picture');
  assert.equal(choosePages([card(2500,520,true)],view).size,1,'a running page stays until it is clearly small');
  assert.equal(choosePages([card(2500,640)],view).size,1,'a 320 px card at full size runs');
  assert.equal(choosePages([card(9000,1000)],view).size,0,'out of view');
  const many=Array.from({length:20},(_,i)=>card(2000+i*90,1000)),run=choosePages(many,view);
  assert.equal(run.size,12);assert.ok(run.has(many[6])&&!run.has(many[19]));
});
test('a picture is chosen for its size on screen; a large image is the original',()=>{
  const widths=[320,1024];
  assert.equal(pictureWidth({kind:'image',widths},100),320);
  assert.equal(pictureWidth({kind:'image',widths},700),1024);
  assert.equal(pictureWidth({kind:'image',widths},2000),0);
  assert.equal(pictureWidth({kind:'page',widths},2000),1024);
  assert.equal(pictureWidth({kind:'image',widths,moving:true},500,250),1024,'a moving image is still while small');
  assert.equal(pictureWidth({kind:'image',widths,moving:true},320,320),0,'and moves from the width a page goes live at');
});
test('pages whose picture no longer holds go live at any size, only in view and a few at a time',()=>{
  const card=(x,more)=>({x,y:1500,width:60,height:40,live:false,...more}),many=Array.from({length:20},(_,i)=>card(2000+i*90));
  assert.equal(chooseReturning(many,view).length,12);assert.equal(chooseReturning(many,view,9).length,3);
  assert.equal(chooseReturning(many,view,40).length,1,'never stuck behind pages that stay');
  assert.deepEqual(chooseReturning([card(9000),card(2500,{live:true})],view),[]);
  const empty=card(2000,{empty:true});assert.equal(chooseReturning([...many,empty],view)[0],empty,'one with nothing to show comes first');
});
test('an image that moves is told from its first bytes',()=>{
  const webp=flags=>Buffer.concat([Buffer.from('RIFF0000WEBPVP8X0000'),Buffer.from([flags,0,0,0])]);
  assert.equal(moves('a.gif',Buffer.alloc(0)),true);
  assert.equal(moves('a.webp',webp(2)),true);assert.equal(moves('a.webp',webp(16)),false);assert.equal(moves('a.webp',Buffer.from('RIFF0000WEBPVP8 0000')),false);
  assert.equal(moves('a.avif',Buffer.from('0000ftypavis')),true);assert.equal(moves('a.avif',Buffer.from('0000ftypavif')),false);
  assert.equal(moves('a.png',Buffer.from('\x89PNG....IHDR....acTL....IDAT','latin1')),true);assert.equal(moves('a.png',Buffer.from('\x89PNG....IHDR....IDATacTL','latin1')),false);
});
test('only files outside the page\'s own folder are noted',()=>{
  const source={resource:{rootId:'r',path:'a/index.html'}};
  assert.deepEqual(outsideFiles(source,['/resources/r/a/index.html','/resources/r/a/img/x.png','/resources/r/shared/my%20style.css','/resources/kit/a/k.js','/resources/r/%E0%A4%A']),[['kit','a/k.js'],['r','shared/my style.css']]);
});
const html={id:'a',content:{kind:'html',resource:{rootId:'r',path:'a/index.html'}}},live={revision:'one'};
test('only local pages and bitmap images get pictures, renamed when the file changes',()=>{
  const p={presentation:{viewport:{width:600,height:400}}};
  const first=pictureSource(html,p,{live}),second=pictureSource(html,p,{live:{revision:'two'}});
  assert.equal(first.slot,second.slot);assert.notEqual(first.stamp,second.stamp);
  assert.notEqual(first.slot,pictureSource(html,p,{live,appearance:'dark'}).slot);
  for(const content of [{kind:'markdown',resource:html.content.resource},{kind:'html',url:'http://127.0.0.1:1/'},{kind:'image',resource:{rootId:'r',path:'a.svg'}},{kind:'pdf',resource:{rootId:'r',path:'a.pdf'}}])
    assert.equal(pictureSource({id:'b',content},p,{live}),null,content.kind);
  assert.equal(pictureSource({id:'c',content:{kind:'image',resource:{rootId:'r',path:'my pics/a.png'}}},p,{live}).version,'/resources/r/my%20pics/a.png','an image is named by its address');
  assert.equal(pictureSource({...html,build:{state:'building'}},p,{live}),null);
});
test('file names outside the pattern are refused',()=>{
  const config={configPath:'/x/config.json'};
  assert.equal(pictureFile(config,'../config.json'),null);
  assert.equal(pictureFile(config,'0123456789abcdef-0123456789abcdef-files.json'),null,'the notes beside a picture are not served');
  assert.equal(pictureFile(config,'0123456789abcdef-0123456789abcdef-320.webp'),path.join(picturesRoot(config),'0123456789abcdef-0123456789abcdef-320.webp'));
});

async function fixture(t,pages=1){
  const root=await mkdtemp(path.join(os.tmpdir(),'tinka-pictures-')),configPath=path.join(root,'config.json'),work=path.join(root,'work');
  t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(work,'a'),{recursive:true});await writeFile(path.join(work,'a/index.html'),'<h1>One</h1>');
  await main(['init','--config',configPath,'--boards',path.join(root,'boards'),'--label','Pictures fixture']);await main(['workspace','init','--config',configPath,'--apply']);
  const config=await loadConfig(configPath),op=operation=>applyOperation(config,operation);
  await op({type:'createBoard',id:'ideas',title:'Ideas'});
  await op({type:'updateWorkspace',patch:{resourceRoots:{work:{path:path.relative(config.workspaceRoot,work)}}}});
  await op({type:'createItem',boardId:'ideas',item:{id:'page',title:'Page',content:{kind:'html',resource:{rootId:'work',path:'a/index.html'}}}});
  for(let i=1;i<pages;i++){await writeFile(path.join(work,`a/${i}.html`),`<h1>${i}</h1>`);await op({type:'createItem',boardId:'ideas',item:{id:`page-${i}`,title:`Page ${i}`,content:{kind:'html',resource:{rootId:'work',path:`a/${i}.html`}}}});}
  return {config,op,work,page:path.join(work,'a/index.html'),stored:async()=>(await readdir(picturesRoot(config)).catch(()=>[])).filter(name=>name.endsWith('.webp')).sort()};
}
const settled=async(service,options)=>{for(let i=0;i<200;i++){const answer=await service.want('ideas',options);if(!answer.pending)return answer;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('still pending');};
const browser={find:async()=>'/browser',open:async()=>({page:async()=>({call:()=>{},close:async()=>{}}),close:async()=>{}}),base:()=>'http://127.0.0.1:1/'};
const drawing={files:{320:Buffer.from('small').toString('base64'),1024:Buffer.from('large').toString('base64')}};
test('pictures are made once, kept beside the config out of Git, and replaced when the file changes',async t=>{
  const f=await fixture(t);let made=0;const render=async()=>{made++;return drawing;};
  const service=createPictureService(f.config,{...browser,render});t.after(()=>service.close());
  const asked=await service.want('ideas');assert.equal(asked.pending,1);assert.deepEqual(asked.pictures,{},'nothing is made up while a picture is on its way');
  const first=Object.values((await settled(service)).pictures)[0];
  assert.deepEqual(first.widths,[320,1024]);assert.equal((await f.stored()).length,2);
  assert.equal(await readFile(path.join(picturesRoot(f.config),'.gitignore'),'utf8').then(text=>text.trim().split('\n').at(-1)),'*');
  await settled(service);assert.equal(made,1);
  const later=createPictureService(f.config,{...browser,render});t.after(()=>later.close());
  assert.equal((await later.want('ideas')).pending,0,'a restart finds them again');
  await writeFile(f.page,'<h1>Two, longer</h1>');
  const stale=await service.want('ideas');assert.equal(stale.pending,1);assert.equal(Object.values(stale.pictures)[0].stale,true);assert.equal(Object.values(stale.pictures)[0].name,first.name);
  const second=Object.values((await settled(service)).pictures)[0];assert.notEqual(second.name,first.name);assert.equal((await f.stored()).length,2,'the old copy is removed');
});
test('a page that draws blank or fails keeps its live page, and is not tried again and again',async t=>{
  const f=await fixture(t);let made=0;
  const blank=createPictureService(f.config,{...browser,render:async()=>{made++;return {blank:true};}});t.after(()=>blank.close());
  assert.deepEqual((await settled(blank)).pictures,{});await settled(blank);assert.equal(made,1);
  await writeFile(f.page,'<h1>Changed</h1>');
  const broken=createPictureService(f.config,{...browser,render:async()=>{made++;throw Error('no');}});t.after(()=>broken.close());
  assert.deepEqual((await settled(broken)).pictures,{});await settled(broken);assert.equal(made,2);
});
test('without a browser there are no pictures and nothing waits for any',async t=>{
  const f=await fixture(t),service=createPictureService(f.config,{...browser,find:async()=>null});t.after(()=>service.close());
  assert.deepEqual(await service.want('ideas'),{supported:false,pending:0,pictures:{}});assert.deepEqual(await f.stored(),[]);
});
test('a page that keeps changing is pictured at once, then at most every 30 s, ending with its final version',async t=>{
  const f=await fixture(t);let clock=0;const made=[];
  const service=createPictureService(f.config,{...browser,now:()=>clock,render:async()=>{made.push(await readFile(f.page,'utf8'));return drawing;}});t.after(()=>service.close());
  const change=async text=>{await writeFile(f.page,text);return service.want('ideas');};
  await settled(service);assert.equal(made.length,1);
  clock=1000;await change('first change');await settled(service);assert.deepEqual(made.slice(1),['first change'],'at once, even just after the first picture');
  for(let i=1;i<=20;i++){clock=1000+i*1000;const answer=await change('change number '+i);assert.equal(answer.pending,1);assert.equal(answer.again,30000-i*1000);assert.equal(Object.values(answer.pictures)[0].stale,true);}
  assert.equal(made.length,2,'held back while it keeps changing');
  clock=31000;const last=Object.values((await settled(service)).pictures)[0];
  assert.deepEqual(made.slice(2),['change number 20'],'one picture, of the final version');assert.equal(last.stale,undefined);
  clock=31500;assert.equal((await service.want('ideas')).pending,0);assert.equal(made.length,3);
  clock=70000;await change('much later');await settled(service);assert.equal(made.at(-1),'much later','after a quiet spell a change is prompt again');
});
const only=answer=>Object.values(answer.pictures)[0];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
test('while a changed page is being drawn the board asks again soon, not after the 30 s',async t=>{
  const f=await fixture(t);let release=()=>{},slow=null;const service=createPictureService(f.config,{...browser,render:async()=>{await slow;return drawing;}});t.after(()=>{release();return service.close();});
  await settled(service);slow=new Promise(resolve=>release=resolve);await writeFile(f.page,'<h1>Changed</h1>');
  await service.want('ideas');for(let i=0;i<100&&!service.status().active;i++)await wait(5);
  const answer=await service.want('ideas');assert.equal(answer.pending,1);assert.equal(answer.again,undefined);
});
test('a page is pictured again when a file it loaded from another folder changes, and only then',async t=>{
  const f=await fixture(t),shared=path.join(f.work,'shared/style.css');let made=0;await mkdir(path.dirname(shared));await writeFile(shared,'h1{color:green}');
  const render=async()=>{made++;return {...drawing,used:['/resources/work/a/index.html','/resources/work/shared/style.css','/resources/work/shared/not-there.css']};};
  await wait(20);const service=createPictureService(f.config,{...browser,render});t.after(()=>service.close());
  const first=only(await settled(service));await settled(service);assert.equal(made,1);
  const later=createPictureService(f.config,{...browser,render});t.after(()=>later.close());
  await settled(later);assert.equal(made,1,'reopening alone makes nothing');
  await writeFile(shared,'h1{color:purple}');await wait(20);
  const stale=await later.want('ideas');assert.equal(only(stale).stale,true);
  const second=only(await settled(later));assert.notEqual(second.name,first.name,'a new name, so no browser keeps the old look');assert.equal(made,2);
  await writeFile(path.join(f.work,'shared/not-there.css'),'h1{}');await wait(20);
  const third=createPictureService(f.config,{...browser,render});t.after(()=>third.close());await settled(third);assert.equal(made,3,'a file that was missing counts too');
});
test('a redraw that fails shows no old picture',async t=>{
  const f=await fixture(t);let bad=false;const service=createPictureService(f.config,{...browser,render:async()=>{if(bad)throw Error('late');return drawing;}});t.after(()=>service.close());
  await settled(service);bad=true;await writeFile(f.page,'<h1>Purple now</h1>');
  const answer=await settled(service);assert.deepEqual(answer.pictures,{});assert.equal(answer.pending,0);
});
test('a browser that crashes is closed once and replaced once, and the pages it was drawing get their picture',async t=>{
  const f=await fixture(t,8);let opened=0,closed=0;
  const open=async()=>{const id=++opened;let die;const dead=new Promise((_resolve,reject)=>die=reject);dead.catch(()=>{});if(id===1)setTimeout(()=>die(Error('The headless browser exited before the picture was saved.')),40);
    return {page:async()=>({call:()=>id===1?dead:null,close:async()=>{}}),close:async()=>{closed++;}};};
  const service=createPictureService(f.config,{...browser,open,render:async call=>{await call();await wait(5);return drawing;}});
  const answer=await settled(service);assert.equal(Object.keys(answer.pictures).length,8);assert.equal(opened,2);
  await service.close();assert.equal(closed,2,'nothing is left running');
});
test('a browser that cannot start is given up on, and nothing waits for it',async t=>{
  const f=await fixture(t,8);let opened=0;const service=createPictureService(f.config,{...browser,open:async()=>{opened++;throw Error('Could not start /browser: EACCES');}});t.after(()=>service.close());
  const answer=await settled(service);assert.equal(answer.supported,false);assert.equal(answer.pending,0);assert.equal(opened,3);
  await service.want('ideas');await wait(20);assert.equal(opened,3);
});
test('pictures deleted while Tinka runs are made again, never named while missing',async t=>{
  const f=await fixture(t);let made=0;const service=createPictureService(f.config,{...browser,render:async()=>{made++;return drawing;}});t.after(()=>service.close());
  await settled(service);await rm(picturesRoot(f.config),{recursive:true});
  assert.deepEqual((await service.want('ideas',{quick:true})).pictures,{});
  assert.equal(only(await settled(service)).widths.length,2);assert.equal(made,2);assert.equal((await f.stored()).length,2);
});
test('many saves in one folder picture each of its pages twice at most, not once per save',async t=>{
  const f=await fixture(t,12);let made=0;const service=createPictureService(f.config,{...browser,render:async()=>{await wait(60);made++;return drawing;}});t.after(()=>service.close());
  for(let i=0;i<6;i++){await writeFile(f.page,`<h1>edit ${i}</h1>`);await service.want('ideas');}
  assert.ok(service.status().queued<=12);for(let i=0;i<300&&(service.status().queued||service.status().active);i++)await wait(10);
  assert.ok(made<=24,`${made} renders`);
});
test('a folder of the same name that Tinka did not make is left alone',async t=>{
  const f=await fixture(t),root=picturesRoot(f.config);await mkdir(root);await writeFile(path.join(root,'holiday.jpg'),'mine');
  const service=createPictureService(f.config,{...browser,render:async()=>drawing});t.after(()=>service.close());
  assert.deepEqual(await service.want('ideas'),{supported:false,pending:0,pictures:{}});assert.deepEqual(await readdir(root),['holiday.jpg']);
});
