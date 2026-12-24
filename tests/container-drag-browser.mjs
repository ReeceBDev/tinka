// What stands in a container is seen while the container is dragged, in its order.
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {applyOperation,getBoardSnapshot} from '../lib/workspace.mjs';

const modulePath = process.env.PLAYWRIGHT_MODULE, {chromium} = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const root = await mkdtemp(path.join(tmpdir(),'tinka-container-drag-')), config = path.join(root,'local/config.json'), boards = path.join(root,'boards'), shots = process.env.TINKA_EVIDENCE_DIR;
let browser;
try {
  await mkdir(path.join(boards,'pages'),{recursive:true});
  await writeFile(path.join(boards,'pages/live.html'),'<!doctype html><title>Live</title><body style="background:gold"><h1>Live page</h1>');
  await main(['init','--config',config,'--boards',boards,'--label','Container drag']); await main(['start','--config',config]);
  const local = JSON.parse(await readFile(config)), cfg = {...local,boardsRoot:boards}, base = `http://127.0.0.1:${local.port}`;
  const op = async (type,args) => (await applyOperation(cfg,{type,boardId:'b',...args})).result;
  await op('createBoard',{id:'b',title:'Container drag'});
  await op('updateWorkspace',{patch:{resourceRoots:{pages:{path:'../pages'}}}});
  const draw = decoration => op('createDecoration',{decoration}), at = (x,y,width,height) => ({x,y,width,height});
  const item = async (id,placement) => (await op('createItem',{item:{id,title:id,content:{kind:'html',resource:{rootId:'pages',path:'live.html'}}},placement:{...placement,presentation:{mode:'panel',viewport:{width:240,height:160}}}})).placementIds[0];
  const live = await item('live',at(0,0,240,200));
  for (const id of ['one','two','three']) await draw({id,type:'text',text:id,textFill:'palette:gold',color:'palette:neutral',...at(0,0,240,80)});
  const inside = ['one','two','three',{placementId:live}];
  await draw({id:'box',type:'region',text:'',color:'palette:sage',...at(40,40,300,300),container:{layout:'vertical',children:inside}});
  await draw({id:'arrow',type:'line',text:'',color:'#7a3b5d',thickness:'thick',route:'straight',from:{decorationId:'one',side:'left'},to:{decorationId:'three',side:'right'}});
  const other = await item('other',at(560,60,240,200));
  browser = await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE ? {executablePath:process.env.CHROMIUM_EXECUTABLE} : {})});
  const page = await (await browser.newContext({viewport:{width:1300,height:900}})).newPage(), errors = [];
  page.on('pageerror',error => errors.push(error.message));
  await page.goto(`${base}/boards/b/`);
  await page.waitForFunction(() => document.getElementById('workspace-paste')?.disabled === false);
  await page.waitForTimeout(500);
  const find = id => page.locator(`#world [data-decoration="${id}"],#world .workspace-card[data-placement="${id}"]`);
  // What a person sees at the place of each thing: at one point in it, whose is the picture?
  const seen = () => page.evaluate(ids => ids.map(id => {
    const el = document.querySelector(`#world [data-decoration="${id}"],#world .workspace-card[data-placement="${id}"]`), r = el.getBoundingClientRect();
    const hit = document.elementsFromPoint(r.right - 16,r.bottom - 12).find(x => x.closest('#world') && x.id !== 'world' && !x.closest('.decoration-line'));
    return hit?.closest('[data-decoration],[data-placement]') === el ? 'seen' : `covered by ${hit?.closest('[data-decoration],[data-placement]')?.outerHTML.slice(0,60)}`;
  }),['one','two','three',live]);
  // The whole pile, from the lowest to the highest.
  const pile = () => page.evaluate(() => [...document.querySelectorAll('#world [data-decoration],#world .workspace-card[data-placement]')]
    .sort((a,b) => getComputedStyle(a).zIndex - getComputedStyle(b).zIndex).map(el => el.dataset.decoration || el.dataset.placement));
  const order = async ids => (await pile()).filter(id => ids.includes(id));
  const whole = ['box','one','two','three',live,'arrow'], all = ['seen','seen','seen','seen'];
  const saved = async () => { const b = await getBoardSnapshot(cfg,'b'); return JSON.stringify([b.placements.map(p => [p.id,p.z]),b.decorations.map(d => [d.id,d.z])]); };
  assert.deepEqual(await seen(),all,'before');
  const before = await pile(), ranks = await order(whole), stored = await saved();
  const hold = async (dx,dy) => { const b = await find('box').boundingBox(); await page.mouse.move(b.x + 40,b.y + 5); await page.mouse.down(); await page.mouse.move(b.x + 50,b.y + 12,{steps:3}); await page.mouse.move(b.x + 40 + dx,b.y + 5 + dy,{steps:8}); };
  // The arrow on two of them travels along.
  const reach = async () => { const [box,arrow] = [await find('box').boundingBox(),await find('arrow').boundingBox()]; return [arrow.x - box.x,arrow.y - box.y].map(Math.round); };
  const attached = await reach();
  const during = async name => {
    await page.waitForTimeout(80); assert.deepEqual(await reach(),attached,`${name}: the arrow`);
    assert.deepEqual(await seen(),all,name); assert.deepEqual(await order(whole),ranks,`${name}: the order in it`);
    assert.deepEqual((await pile()).slice(-whole.length).sort(),[...whole].sort(),`${name}: above everything else`);
    if (shots) await page.screenshot({path:path.join(shots,`${name}.png`)});
  };
  // Over another card, and Escape.
  await hold(430,60); await during('container'); await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(300);
  assert.deepEqual(await pile(),before); assert.equal(await page.locator('.is-lifted').count(),0); assert.equal(await saved(),stored);
  // Interrupted by the system.
  await hold(200,60); await during('interrupted'); await page.evaluate(() => { const viewport = document.getElementById('viewport'); viewport.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1,pointerType:'mouse'})); }); await page.mouse.up(); await page.waitForTimeout(400);
  assert.deepEqual(await pile(),before,'interrupted'); assert.equal(await page.locator('.is-lifted').count(),0,'interrupted'); assert.equal(await saved(),stored);
  // Dropped beside it.
  await hold(20,120); await during('dropped'); await page.mouse.up(); await page.waitForTimeout(700);
  assert.deepEqual(await pile(),before); assert.equal(await page.locator('.is-lifted').count(),0); assert.equal(await saved(),stored); assert.deepEqual(await seen(),all);
  // Several things at once: the container and the other card. The board takes no Select all
  // while the drop before is still being saved; Paste is off until then.
  await page.waitForFunction(() => document.getElementById('workspace-paste')?.disabled === false);
  await page.keyboard.press('Escape'); await page.mouse.click(1200,800); await page.keyboard.press('Meta+a');
  await page.waitForFunction(count => document.querySelectorAll('#world :is([data-decoration],.workspace-card[data-placement]).selected').length === count,before.length);
  const b = await find('box').boundingBox(); await page.mouse.move(b.x + 40,b.y + 5); await page.mouse.down(); await page.mouse.move(b.x + 60,b.y + 30,{steps:6}); await page.waitForTimeout(100);
  assert.deepEqual(await seen(),all,'several'); assert.deepEqual(await pile(),before,'several keep their order'); assert.ok(await page.locator('.workspace-dragging').count(),'several are dragged');
  if (shots) await page.screenshot({path:path.join(shots,'several.png')});
  await page.keyboard.press('Escape'); await page.mouse.up(); await page.waitForTimeout(300);
  assert.deepEqual(await pile(),before); assert.equal(await page.locator('.is-lifted').count(),0);
  // Moved with an arrow key.
  await page.mouse.click(1200,800); const c = await find('box').boundingBox(); await page.mouse.click(c.x + 40,c.y + 5); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500);
  assert.deepEqual(await seen(),all,'arrow key'); assert.deepEqual(errors,[]);
  console.log('A dragged container shows what is in it, in its order; the pile stays as it was.');
} finally { await browser?.close(); await main(['stop','--config',config]).catch(() => {}); await rm(root,{recursive:true,force:true}); }
