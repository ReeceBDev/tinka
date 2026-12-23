// Headless checks for the pictures a large board shows (public/drawn-cards.js): a page card
// always holds its running page or a loaded picture, whatever the server answers and however
// late; an image goes back to its original; pages never all start at once. The answers are made
// up here, so no second browser is needed to draw pictures. A picture of another file version,
// or of an image the card no longer shows, never gets onto a card.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation,getBoardSnapshot} from '../lib/workspace.mjs';
import {listen,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
process.env.TINKA_PICTURES='off';
const root=await mkdtemp(path.join(os.tmpdir(),'tinka-drawn-')),work=path.join(root,'work'),PAGES=30;
const svg=colour=>`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="${colour}"/></svg>`;
let server,browser,checks=0;const errors=[],ok=(value,message)=>{assert.ok(value,message);checks++;};
try{
 const file=path.join(root,'config.json');await main(['init','--config',file,'--boards',path.join(root,'boards'),'--label','Drawn fixture']);await main(['workspace','init','--config',file,'--apply']);
 const config=await loadConfig(file),op=operation=>applyOperation(config,operation);await mkdir(work,{recursive:true});
 await op({type:'createBoard',id:'big',title:'Big'});await op({type:'updateWorkspace',patch:{resourceRoots:{work:{path:path.relative(config.workspaceRoot,work)}}}});
 for(let i=0;i<PAGES;i++){await mkdir(path.join(work,`p${i}`));const name=i?'index.html':'D-v1.html';await writeFile(path.join(work,`p${i}/${name}`),`<h1>Page ${i}</h1>`);if(!i)await writeFile(path.join(work,'p0/D-v2.html'),'<h1>Page 0, again</h1>');
  await op({type:'createItem',boardId:'big',item:{id:`p${i}`,title:`Page ${i}`,content:{kind:'html',resource:{rootId:'work',path:`p${i}/${name}`}}},placement:{x:i%6*700,y:Math.floor(i/6)*500,width:640,height:440}});}
 for(const name of ['a.png','b.png','c.png'])await writeFile(path.join(work,name),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64'));
 await op({type:'createItem',boardId:'big',item:{id:'pic',title:'Pic',content:{kind:'image',resource:{rootId:'work',path:'a.png'}}},placement:{x:0,y:2600,width:640,height:440}});
 const {placements,items}=await getBoardSnapshot(config,'big'),stack=items.p0.versionStack,versionOf=p=>p.itemId==='pic'?'/resources/work/a.png':p.itemId==='p0'?stack.defaultId:'',all=(name,more={})=>Object.fromEntries(placements.map((p,i)=>[p.id,{kind:p.itemId==='pic'?'image':'page',name:`${String(i).padStart(16,'0')}-${name}`,widths:[320,1024],...(versionOf(p)?{version:versionOf(p)}:{}),...more}]));
 const image=placements.find(p=>p.itemId==='pic').id,versioned=placements.find(p=>p.itemId==='p0').id,without=(answer,id)=>Object.fromEntries(Object.entries(answer).filter(([key])=>key!==id)),A='a'.repeat(16),B='b'.repeat(16),none={supported:true,pending:0,pictures:{}};
 server=await listen(config,{port:0});browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
 // answer(): what the server says next; gone: names that are no longer there.
 const open=async(answer,{delay=0}={})=>{
  const page=await(await browser.newContext({viewport:{width:1200,height:800},colorScheme:'light'})).newPage(),state={answer,asked:0,missing:0,gone:null,delay,hold:null,holdFile:null};
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/boards/big/pictures',async route=>{const value=state.answer,hold=state.hold;state.asked++;if(state.delay)await new Promise(resolve=>setTimeout(resolve,state.delay));await hold;await(typeof value==='number'?route.fulfill({status:value,json:{error:'no'}}):route.fulfill({json:value})).catch(()=>{});});
  await page.route('**/pictures/*.webp',async route=>{if(state.holdFile&&route.request().url().includes(state.holdFile.name)){state.holdFile.asked=true;await state.holdFile.until;}return state.gone&&route.request().url().includes(state.gone)?(state.missing++,route.fulfill({status:404,body:''})):route.fulfill({contentType:'image/svg+xml',headers:{'cache-control':'private, max-age=31536000, immutable'},body:svg('teal')});});
  await page.goto(`http://127.0.0.1:${server.address().port}/boards/big/`);await page.waitForSelector('#world .workspace-card');
  // The rule, watched all the time: a card in view never holds neither.
  await page.evaluate(()=>{window.most=0;window.empty=0;setInterval(()=>{const cards=[...document.querySelectorAll('#world .workspace-card:not(.is-away) .workspace-live-preview')];
   window.empty=Math.max(window.empty,cards.filter(c=>{const f=c.querySelector('iframe'),i=c.querySelector('.workspace-page-picture');return !(f&&!f.classList.contains('is-arriving'))&&!(i&&i.naturalWidth);}).length);window.most=Math.max(window.most,document.querySelectorAll('#world .workspace-live-preview iframe').length);},30);});
  return {page,state};
 };
 // gate() holds something on its way until released.
 const gate=()=>{let release;const until=new Promise(resolve=>release=resolve);return {until,release};};
 const look=page=>page.evaluate(id=>({frames:document.querySelectorAll('#world .workspace-live-preview iframe').length,pictures:[...document.querySelectorAll('.workspace-page-picture')].filter(i=>i.naturalWidth).length,names:[...new Set([...document.querySelectorAll('.workspace-page-picture')].map(i=>i.src.split('-').at(-2)))].join(),
  image:document.querySelector(`[data-placement="${id}"] .workspace-card-preview > img`).getAttribute('src'),empty:window.empty,most:window.most}),image);
 const until=async(page,test,message)=>{const end=Date.now()+15000;for(;;){const now=await look(page);if(test(now))return now;if(Date.now()>end)assert.fail(`${message}: ${JSON.stringify(now)}`);await page.waitForTimeout(150);}};
 const whole=async page=>{await page.mouse.move(600,400);await page.keyboard.press('Shift+Digit1');await page.waitForTimeout(500);};
 const nudge=async page=>{await page.mouse.move(600,400);await page.mouse.wheel(0,40);await page.waitForTimeout(500);await page.mouse.wheel(0,-40);await page.waitForTimeout(700);};

 // An answer later than the board's own wait still reaches the cards.
 {const {page,state}=await open({supported:true,pending:0,pictures:all(A)},{delay:2600});await whole(page);
  const late=await until(page,now=>now.pictures===PAGES&&now.frames===0,'late answer');ok(late.empty===0,'no card is ever empty');await nudge(page);ok((await look(page)).empty===0,'nor after a pan');
  // Dark: its pictures are still to be made. The light ones stay and no page starts.
  state.delay=0;state.answer={supported:true,pending:PAGES,pictures:{},waiting:Object.fromEntries(placements.map(p=>[p.id,versionOf(p)]))};await page.evaluate(()=>{window.most=0;});await page.emulateMedia({colorScheme:'dark'});await page.waitForTimeout(1500);
  let now=await look(page);ok(now.most===0&&now.pictures===PAGES,`the current pictures stay: ${JSON.stringify(now)}`);
  state.answer=503;await page.waitForTimeout(2500);now=await look(page);ok(now.most===0&&now.pictures===PAGES&&now.empty===0,`an error answer changes nothing: ${JSON.stringify(now)}`);
  state.answer={supported:true,pending:0,pictures:all(B)};now=await until(page,value=>value.names===B,'new pictures replace them once they exist');ok(now.most===0&&now.empty===0,`without starting a page: ${JSON.stringify(now)}`);
  // Redraws that failed: every page in view goes live, a few at a time, and only then loses its picture.
  state.answer=none;await page.evaluate(()=>{window.most=0;window.arriving=0;setInterval(()=>{window.arriving=Math.max(window.arriving,document.querySelectorAll('iframe.is-arriving').length);},10);});
  await page.emulateMedia({colorScheme:'light'});now=await until(page,value=>value.frames===PAGES&&value.pictures===0,'pages take over');ok(now.empty===0,'no card is empty on the way');ok(await page.evaluate(()=>window.arriving)<=12,'at most twelve start at once');
  ok(now.image.startsWith('/resources/'),`an image without a picture shows its original: ${now.image}`);await page.context().close();}

 // Pictures that are named but gone: the pages come back, and nothing loops.
 {const {page,state}=await open({supported:true,pending:0,pictures:all(A)});await whole(page);await until(page,now=>now.pictures===PAGES&&now.frames===0,'pictures');
  state.gone=B;state.answer={supported:true,pending:0,pictures:all(B)};await page.emulateMedia({colorScheme:'dark'});await page.waitForTimeout(2000);const before=[state.asked,state.missing];await page.waitForTimeout(3000);
  const now=await look(page);ok(now.empty===0&&now.pictures+now.frames>=PAGES,`every card keeps something: ${JSON.stringify(now)}`);ok(state.asked-before[0]<=2&&state.missing-before[1]<=2,`no loop: ${state.asked-before[0]} questions, ${state.missing-before[1]} misses in 3 s`);await page.context().close();}

 // A board opened after its picture files were deleted: every page comes back by itself, without a pan.
 {const {page,state}=await open({supported:true,pending:0,pictures:all(A)});await whole(page);await until(page,now=>now.pictures===PAGES&&now.frames===0,'pictures');
  state.gone=B;state.answer={supported:true,pending:0,pictures:all(B)};const slow=gate();state.holdFile={name:B,until:slow.until};await page.reload();await page.waitForSelector('#world .workspace-card');await whole(page);state.answer=none;slow.release();
  await until(page,now=>now.frames===PAGES,'every page is back');checks++;await page.context().close();}

 // A picture lands just after its card turned to something else.
 const wears=(page,id)=>page.evaluate(id=>{const card=document.querySelector(`.workspace-card[data-placement="${id}"]`);return {picture:[...card.querySelectorAll('img')].map(i=>i.getAttribute('src')||'').find(src=>src.startsWith('/pictures/'))||null,page:!!card.querySelector('.workspace-live-preview iframe')};},id);
 const asking=async(page,state)=>{const held=gate(),before=state.asked;state.hold=held.until;while(state.asked===before)await page.waitForTimeout(5);state.hold=null;return held;},
  worn=async(page,id)=>{for(let i=0;i<25;i++){const now=await wears(page,id);if(now.picture)return now.picture;await page.waitForTimeout(25);}return null;};
 // The person steps from V2 to V1 while an answer about V2 is on its way, and V1 has no picture to give.
 {ok(stack.versions.length===2,'two file versions');const {page,state}=await open({supported:true,pending:1,pictures:all(A)});await whole(page);await until(page,now=>now.pictures===PAGES&&now.frames===0,'pictures');
  state.answer={supported:true,pending:1,again:9000,pictures:all(B)};const held=await asking(page,state),asked=state.asked,next=gate();state.answer={supported:true,pending:0,pictures:without(all(B),versioned)};state.hold=next.until;
  await page.evaluate(id=>document.querySelector(`.workspace-card[data-placement="${id}"] [data-file-version-step="previous"]`).click(),versioned);held.release();const early=await worn(page,versioned);ok(!early,`V1 does not wear V2's picture: ${early}`);
  await until(page,now=>now.names===B&&now.pictures===PAGES-1,'the other cards take the same answer');for(let i=0;i<150&&state.asked===asked;i++)await page.waitForTimeout(20);ok(state.asked>asked,'V1 is asked about at once, not when that answer said to ask again');
  next.release();await nudge(page);await nudge(page);const now=await wears(page,versioned);ok(!now.picture&&now.page,`nor later: ${JSON.stringify(now)}`);await page.context().close();}
 // An image is replaced by another file, once while an answer and once while its picture is on its way.
 {const {page,state}=await open({supported:true,pending:1,pictures:all(A)});await whole(page);await until(page,now=>now.pictures===PAGES&&now.frames===0&&now.image.startsWith('/pictures/'),'pictures');
  const turn=async name=>{const saved=op({type:'updateItem',itemId:'pic',patch:{content:{kind:'image',resource:{rootId:'work',path:name}}}});await page.waitForFunction(([id,name])=>document.querySelector(`[data-placement="${id}"] .workspace-card-preview > img`).dataset.full.includes(name),[image,name]);return {saved};};
  const held=await asking(page,state);const {saved}=await turn('b.png');held.release();let now=await worn(page,image);await saved;ok(!now,`a replaced image does not wear the old one's picture: ${now}`);
  const pictured={...all(A),[image]:{...all(A)[image],version:'/resources/work/b.png'}};state.answer={supported:true,pending:1,pictures:pictured};await until(page,value=>value.image.startsWith('/pictures/'),'the new image gets its own picture');
  const file=gate();state.holdFile={name:B,until:file.until};state.answer={supported:true,pending:0,pictures:{...pictured,[image]:{...pictured[image],name:`9999999999999999-${B}`}}};while(!state.holdFile.asked)await page.waitForTimeout(20);
  const last=await turn('c.png');file.release();now=await worn(page,image);await last.saved;ok(!now,`nor one that was still loading: ${now}`);await page.context().close();}
 // Answers that overlap: one counts while a later question is out, and never replaces a later answer.
 {const {page,state}=await open({supported:true,pending:0,pictures:all(A)}),C='c'.repeat(16),say=name=>{state.answer={supported:true,pending:0,pictures:all(name)};};await whole(page);await until(page,now=>now.names===A&&now.frames===0,'pictures');
  const ask=async(name,colorScheme)=>{say(name);const asked=asking(page,state);await page.emulateMedia({colorScheme});return asked;};
  const first=await ask(B,'dark'),second=await ask(C,'light');first.release();await until(page,now=>now.names===B,'an answer counts while a later question is out');second.release();await until(page,now=>now.names===C,'the later answer follows');checks+=2;
  const late=await ask(A,'dark'),soon=await ask(B,'light');soon.release();await until(page,now=>now.names===B,'the later answer');late.release();await page.waitForTimeout(600);ok((await look(page)).names===B,'an older answer does not replace it');await page.context().close();}
 assert.deepEqual(errors,[]);console.log(`Board pictures: ${checks} checks passed.`);
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(root,{recursive:true,force:true});}
