import assert from 'node:assert/strict';
import test from 'node:test';
import {ReaderCanvas, resourceSize, shapeFit, FILL_MIN_ZOOM, FILL_MAX_ZOOM, STEADY_PAUSE} from '../public/reader-canvas.js';

test('resource dimensions reject invalid input and bound decoded images without changing aspect', () => {
  for (const pair of [[NaN, 20], [Infinity, 20], [20, 0], [-1, 20], ['400', 200]]) assert.equal(resourceSize(...pair), null);
  assert.deepEqual(resourceSize(2360, 1822), {width:2360, height:1822});
  assert.deepEqual(resourceSize(32768, 16384), {width:16384, height:8192});
});
test('resource pan never exposes empty canvas beyond a large surface and centers a small one', () => {
  const canvas = {area:() => ({width:1000,height:800}), sheet:{offsetWidth:2360,offsetHeight:1822}};
  const clamp = view => ReaderCanvas.prototype.clamp.call(canvas, view);
  assert.deepEqual(clamp({zoom:1,x:400,y:100}), {zoom:1,x:0,y:0});
  assert.deepEqual(clamp({zoom:1,x:-9999,y:-9999}), {zoom:1,x:-1360,y:-1022});
  assert.deepEqual(clamp({zoom:.25,x:400,y:-9999}), {zoom:.25,x:205,y:172.25});
});
test('Fill takes the whole stage at 100%, less a reserved right edge, and Fit leaves it', () => {
  const calls = [];
  const canvas = Object.assign(Object.create(ReaderCanvas.prototype), {fill:true, view:{zoom:1,x:0,y:0}, area:() => ({width:1920,height:968}), reserveRight:() => 384, sheet:{offsetWidth:1536,offsetHeight:968}, onLeaveFill:() => calls.push('leave')});
  const call = (name, ...args) => canvas[name](...args);
  assert.deepEqual(call('fitSize'), {width:1536, height:968});
  assert.deepEqual(call('fittedView'), {zoom:1, x:0, y:0});
  // Pinned to the stage's top left (never centered beside the Inspector) at any zoom, within 25%–500%.
  assert.deepEqual(call('clamp', {zoom:2.5, x:300, y:-40}), {zoom:2.5, x:0, y:0});
  assert.deepEqual(call('clamp', {zoom:40, x:0, y:0}), {zoom:FILL_MAX_ZOOM, x:0, y:0});
  assert.deepEqual(call('clamp', {zoom:.02, x:0, y:0}), {zoom:FILL_MIN_ZOOM, x:0, y:0});
  assert.equal(call('canPan', 0, 400), false, 'A filled page never pans; it scrolls itself');
  canvas.reserveRight = () => 0; canvas.sheet = {offsetWidth:1920,offsetHeight:968};
  assert.deepEqual(call('fitSize'), {width:1920, height:968});
  assert.equal(call('leaveFill'), true);
  assert.deepEqual(calls, ['leave']);
  assert.equal(canvas.fill, false);
  assert.equal(call('leaveFill'), false, 'Leaving Fill twice does nothing');
  // Out of Fill, the saved surface fits as before.
  canvas.resourceSize = {width:1000, height:720};
  assert.deepEqual(call('fitSize'), {width:1000, height:720});
});
test('Zoom on a filled page is the browser\'s ⌘+ / ⌘−: it lays out at the stage over the zoom and still covers the stage', () => {
  const props = {};
  const stage = {clientWidth:1440, clientHeight:807, style:{setProperty:(k, v) => { props[k] = v; }}, dataset:{}};
  const plane = {style:{}};
  const canvas = Object.assign(Object.create(ReaderCanvas.prototype), {fill:true, fitted:true, view:{zoom:1,x:0,y:0}, stage, plane, sheet:{offsetWidth:1440,offsetHeight:807}, area:() => ({width:1440,height:807}), reserveRight:() => 0, onChange(){}, onBack(){}, onLeaveFill(){}, backView:null, glide:0, stopGlide(){}});
  canvas.zoomTo(1.5625, 10, 10);
  assert.equal(canvas.fill, true, 'Zooming keeps Fill');
  assert.deepEqual(canvas.view, {zoom:1.5625, x:0, y:0}, 'Drawn from the top left, not about the pointer');
  assert.deepEqual([props['--reader-fit-w'], props['--reader-fit-h']], ['922px', '516px'], 'The page lays out at 1440 × 807 over 156%');
  assert.match(plane.style.transform, /translate\(0px, 0px\) scale\(1.5625\)/);
  canvas.zoomTo(.5);
  assert.deepEqual([props['--reader-fit-w'], props['--reader-fit-h']], ['2880px', '1614px'], 'Zooming out gives the page a wider layout');
  // A stage change keeps the zoom; resting (Fill again, a new Tinka) returns to 100%.
  canvas.area = () => ({width:1024, height:807});
  canvas.resize();
  assert.deepEqual([canvas.view.zoom, props['--reader-fit-w']], [.5, '2048px']);
  canvas.rest();
  assert.deepEqual([canvas.view, props['--reader-fit-w'], props['--reader-fit-h']], [{zoom:1,x:0,y:0}, '1024px', '807px']);
});
test('A magnified window pans only while it overflows the stage that way', () => {
  const canvas = Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, area:() => ({width:1024,height:807}), sheet:{offsetWidth:1000,offsetHeight:720}});
  canvas.view = {zoom:1.5625, x:-269, y:-159};
  assert.equal(canvas.canPan(0, 100), true, 'Its top is out of view above');
  canvas.view = {zoom:1.5625, x:0, y:0};
  assert.equal(canvas.canPan(0, 100), false, 'At its top it cannot go further up');
  assert.equal(canvas.canPan(100, 0), false, 'Nor further left');
  assert.equal(canvas.canPan(-100, -100), true, 'But can still move towards its right and bottom');
  canvas.view = {zoom:.5, x:262, y:223};
  assert.equal(canvas.canPan(0, -100), false, 'A window smaller than the stage stays centered');
});
test('Explicit Fit width fills to stage width and Fit page frames the whole surface, scaling past 100%', () => {
  // `fitChoice` is the fit in use (as chosen from the % menu), whatever the default.
  const fitted = (fitChoice, w, h, area = {width:1440, height:948}, opts) => Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode:'page', fitChoice, area:() => area, sheet:{offsetWidth:w, offsetHeight:h}}).fittedView(opts);
  // A tall page saved at 1440 × 6000 reads at 100% from its top, instead of 15.8% whole.
  assert.deepEqual(fitted('width', 1440, 6000), {zoom:1, x:0, y:0});
  assert.ok(Math.abs(fitted('page', 1440, 6000).zoom - 948/6000) < 1e-9);
  // A 2360 × 1822 HTML chart fits its width (61%), top first; as a page it would be height-bound (52%).
  const chart = fitted('width', 2360, 1822);
  assert.ok(Math.abs(chart.zoom - 1440/2360) < 1e-9);
  assert.deepEqual([chart.x, chart.y], [0, 0]);
  assert.ok(Math.abs(fitted('page', 2360, 1822).zoom - 948/1822) < 1e-9);
  // A surface smaller than the stage scales past 100% on explicit Fit width / Fit page.
  const card = fitted('width', 1160, 880, {width:1920, height:1024});
  assert.ok(Math.abs(card.zoom - 1920/1160) < 1e-9);
  assert.deepEqual([card.x, card.y], [0, 0]);
  const cardPage = fitted('page', 1160, 880, {width:1920, height:1024});
  assert.ok(Math.abs(cardPage.zoom - 1024/880) < 1e-9);
  assert.deepEqual([cardPage.x, cardPage.y], [Math.round((1920 - 1160 * 1024 / 880) / 2), 0]);
  // Resting/auto-open caps at 100% and centers smaller surfaces.
  assert.deepEqual(fitted('width', 1000, 720, undefined, {maxZoom:1}), {zoom:1, x:220, y:114});
  // Something matching the stage aspect fits identically either way.
  assert.deepEqual(fitted('width', 1440, 948), {zoom:1, x:0, y:0});
  assert.deepEqual(fitted('width', 1440, 948), fitted('page', 1440, 948));
  // Wide, short content is width-bound in both modes; on a phone the fitted chart is short enough to center.
  assert.deepEqual(fitted('width', 3000, 600), fitted('page', 3000, 600));
  const phone = fitted('width', 2360, 1822, {width:390, height:700});
  assert.ok(Math.abs(phone.zoom - 390/2360) < 1e-9 && phone.y === Math.round((700 - 1822 * 390/2360) / 2));
});
test('The default fit follows the kind, and for media its shape (width first); a choice overrides it', () => {
  const room = {width:1440, height:948};
  const canvas = (fitMode, w, h, area = room) => Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode, fitChoice:null, area:() => area, sheet:{offsetWidth:w, offsetHeight:h}});
  // A document saved as one tall image (2344 × 6441) fits its width at 61% from the top, not 15% whole.
  const tall = canvas('page', 2344, 6441);
  assert.equal(tall.defaultFit(), 'width');
  const view = tall.fittedView();
  assert.ok(Math.abs(view.zoom - 1440/2344) < 1e-9 && view.y === 0, `tall page-like image: ${view.zoom}`);
  // Width first: Fit width unless Fit page shows at least 75% of its scale. A 2344 × 4833 decide
  // tile and a portrait photo (cropped, accepted) open at their width in a 1440 × 848 stage.
  const desk = {width:1440, height:848};
  for (const [w, h] of [[2344, 4833], [2344, 6441], [3024, 4032]]) assert.equal(shapeFit(desk, w, h), 'width', `${w} × ${h} opens at Fit width`);
  // Landscape photos, slides, wide diagrams and icons stay whole; so does anything no wider than
  // the stage that is not page-like and tall (a phone screenshot at a desktop window).
  for (const [w, h] of [[4032, 3024], [1920, 1080], [3200, 900], [96, 96], [1179, 2556], [1080, 2400]]) assert.equal(shapeFit(desk, w, h), 'page', `${w} × ${h} stays Fit page`);
  for (const [w, h] of [[1600, 1260], [1179, 2556]]) assert.equal(shapeFit(room, w, h), 'page', `${w} × ${h} stays Fit page at 1440 × 948`);
  // A narrow very tall page (narrower than the stage) auto-opens at 100% from its top, and scales up on explicit Fit width.
  const narrow = canvas('page', 1000, 6000, {width:1920, height:1032});
  assert.equal(narrow.defaultFit(), 'width');
  assert.deepEqual(narrow.fittedView({maxZoom:1}), {zoom:1, x:460, y:0});
  assert.deepEqual(narrow.fittedView(), {zoom:1.92, x:0, y:0});
  // A small tall image that nearly fits shows whole; one that does not reads from its top at 100%.
  assert.equal(shapeFit(room, 300, 900), 'page');
  assert.equal(shapeFit(room, 600, 2400), 'width');
  // On a phone the decide tile is close enough to whole; the longer page still fits its width.
  assert.equal(shapeFit({width:390, height:700}, 2344, 4833), 'page');
  assert.equal(shapeFit({width:390, height:700}, 2344, 6441), 'width');
  // Documents always fit their width; a PDF or video fills the stage, so it fits whole.
  assert.equal(canvas('width', 1000, 720).defaultFit(), 'width');
  assert.equal(canvas('page', 1440, 948).defaultFit(), 'page');
  // Invalid sizes fall back to Fit page.
  for (const bad of [[0, 10], [NaN, 10], [10, Infinity]]) assert.equal(shapeFit(room, ...bad), 'page');
  // A choice overrides the default until the next Tinka or version.
  tall.fitChoice = 'page';
  assert.equal(tall.currentFit(), 'page');
  assert.ok(Math.abs(tall.fittedView().zoom - 948/6441) < 1e-9);
  tall.setFitMode('page');
  assert.deepEqual([tall.fitChoice, tall.currentFit()], [null, 'width']);
});
const live = (w, h, area = {width:1440, height:848}, extra = {}) => Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode:'page', fitChoice:null, fitted:true, view:{zoom:1,x:0,y:0}, glide:0, backView:null,
  area:() => area, sheet:{offsetWidth:w, offsetHeight:h}, stage:{clientWidth:area.width, clientHeight:area.height, style:{setProperty(){}}, dataset:{}}, plane:{style:{}},
  onChange(){}, onBack(){}, stopGlide(){}, fitSize:() => ({width:w, height:h}), ...extra});
test('The pill names the fit in use and switches to the other; F does the same', () => {
  const tile = live(2344, 4833);
  tile.rest();
  assert.equal(tile.fitInUse(), 'width');
  assert.ok(Math.abs(tile.view.zoom - 1440/2344) < 1e-9 && tile.view.y === 0);
  tile.toggleFit();
  assert.deepEqual([tile.fitInUse(), tile.fitChoice], ['page', 'page']);
  assert.ok(Math.abs(tile.view.zoom - 848/4833) < 1e-9);
  tile.toggleFit();
  assert.deepEqual([tile.fitInUse(), tile.fitChoice], ['width', null], 'Back to the default, which stays adaptive');
  // Zoomed off any fit, the pill goes back to the fit to show.
  tile.zoomTo(.3);
  assert.equal(tile.fitInUse(), null);
  tile.toggleFit();
  assert.equal(tile.fitInUse(), 'width');
  // Where both fits are the same (e.g. a stage-sized PDF/video), the pill stays put.
  const same = live(1440, 848);
  same.rest();
  assert.deepEqual([same.sameFits(), same.fitInUse(), same.toggleFit()], [true, 'page', false]);
  // Small/narrow media auto-open capped at 100% with fitInUse() === null, and explicit fit scales up cleanly.
  const icon = live(96, 96);
  icon.rest();
  assert.deepEqual([icon.view.zoom, icon.sameFits(), icon.fitInUse()], [1, false, null]);
  assert.equal(icon.toggleFit(), true);
  assert.equal(icon.fitInUse(), 'page');
  assert.ok(Math.abs(icon.view.zoom - 848 / 96) < 1e-9);
  assert.equal(icon.toggleFit(), true);
  assert.deepEqual([icon.fitInUse(), icon.view.zoom], ['width', 10]);
  // A tall narrow phone screenshot (390 × 1200) opens capped <= 100% and scales up on Fit width.
  const phoneShot = live(390, 1200, {width:1440, height:948});
  phoneShot.rest();
  assert.ok(Math.abs(phoneShot.view.zoom - 948 / 1200) < 1e-9);
  assert.equal(phoneShot.fitInUse(), 'page');
  assert.equal(phoneShot.toggleFit(), true);
  assert.equal(phoneShot.fitInUse(), 'width');
  assert.ok(Math.abs(phoneShot.view.zoom - 1440 / 390) < 1e-9);
  // A narrow tall image (1000 × 6000 in 1920 × 1032) auto-opens at 100% with fitInUse() === null.
  const narrowTall = live(1000, 6000, {width:1920, height:1032});
  narrowTall.rest();
  assert.deepEqual([narrowTall.view.zoom, narrowTall.fitInUse()], [1, null]);
  assert.equal(narrowTall.toggleFit(), true);
  assert.deepEqual([narrowTall.fitInUse(), narrowTall.view.zoom], ['width', 1.92]);
  // A filled page has no fit in use.
  assert.equal(live(1000, 720, undefined, {fill:true}).fitInUse(), null);
});
test('Fill to Fit width on a fixed-viewport HTML card scales past 100% and resizes uncapped until next item', () => {
  let area = {width:1920, height:1024};
  const sheet = {offsetWidth:1920, offsetHeight:1024};
  const card = Object.assign(Object.create(ReaderCanvas.prototype), {
    fill:true, fitMode:'width', fitChoice:null, fitted:true, fitMaxZoom:1, view:{zoom:1, x:0, y:0},
    glide:0, backView:null, resourceSize:{width:1160, height:880},
    area:() => area, sheet, stage:{clientWidth:1920, clientHeight:1024, style:{setProperty(){}}, dataset:{}},
    plane:{style:{}}, onChange(){}, onBack(){}, stopGlide(){},
    onLeaveFill:() => { sheet.offsetWidth = 1160; sheet.offsetHeight = 880; },
    fitSize:() => card.fill ? {width:area.width, height:area.height} : {width:1160, height:880},
  });
  assert.equal(card.fitInUse(), null);
  assert.equal(card.toggleFit(), true);
  assert.equal(card.fill, false);
  assert.equal(card.fitInUse(), 'width');
  assert.ok(Math.abs(card.view.zoom - 1920 / 1160) < 1e-9);
  assert.deepEqual([card.view.x, card.view.y], [0, 0]);
  // Resizing the stage (e.g. toggling Notes) preserves the uncapped explicit Fit width.
  area = {width:1600, height:1024};
  card.resize();
  assert.equal(card.fitInUse(), 'width');
  assert.ok(Math.abs(card.view.zoom - 1600 / 1160) < 1e-9);
  // Toggling switches to uncapped Fit page; zooming to 100% clears fitInUse().
  assert.equal(card.toggleFit(), true);
  assert.equal(card.fitInUse(), 'page');
  assert.ok(Math.abs(card.view.zoom - 1024 / 880) < 1e-9);
  card.zoomTo(1);
  assert.deepEqual([card.view.zoom, card.fitInUse()], [1, null]);
  // Step zoom stops cleanly on uncapped Fit page and Fit width.
  card.stepZoom(1);
  assert.ok(Math.abs(card.view.zoom - 1024 / 880) < 1e-9);
  assert.equal(card.fitInUse(), 'page');
  card.stepZoom(1);
  assert.ok(Math.abs(card.view.zoom - 1600 / 1160) < 1e-9);
  assert.equal(card.fitInUse(), 'width');
  // Switching to a new item resets the auto-open 100% cap.
  card.setFitMode('page');
  sheet.offsetWidth = 96; sheet.offsetHeight = 96;
  card.rest();
  assert.deepEqual([card.view.zoom, card.fitInUse()], [1, null]);
});
test('− and + stop on Fit width and Fit page when a 1.25× step would pass them', () => {
  const tile = live(2344, 4833), width = 1440/2344, page = 848/4833;
  tile.fit('page');
  const steps = [];
  for (let i = 0; i < 8; i++) { tile.stepZoom(1); steps.push(Math.round(tile.view.zoom * 1000) / 10); }
  assert.deepEqual(steps, [21.9, 27.4, 34.3, 42.8, 53.5, 61.4, 76.8, 96]);
  tile.view = {...tile.view, zoom:.75}; tile.fitted = false;
  tile.stepZoom(-1);
  assert.ok(Math.abs(tile.view.zoom - width) < 1e-9, 'Down from 75% stops at Fit width');
  assert.equal(tile.fitInUse(), 'width', 'A fit reached by stepping counts as the fit in use');
  tile.view = {...tile.view, zoom:.2};
  tile.stepZoom(-1);
  assert.ok(Math.abs(tile.view.zoom - page) < 1e-9, 'Down from 20% stops at Fit page');
  tile.stepZoom(-1);
  assert.ok(Math.abs(tile.view.zoom - page / 1.25) < 1e-9, 'then steps on');
  // A filled page zooms as the browser does, without stops.
  const filled = live(1000, 720, undefined, {fill:true, syncFitSize(){}});
  filled.stepZoom(1);
  assert.equal(filled.view.zoom, 1.25);
});
test('A scroll gesture keeps to its main direction over fixed-size content', () => {
  const tile = live(2344, 4833);
  tile.rest();
  assert.deepEqual(tile.steadyWheel(3, 40, {}, 1000), {dx:0, dy:40});
  assert.deepEqual(tile.steadyWheel(30, 10, {}, 1100), {dx:0, dy:10}, 'Drift sideways mid-gesture is dropped');
  assert.deepEqual(tile.steadyWheel(30, 2, {}, 1100 + STEADY_PAUSE + 1), {dx:30, dy:0}, 'After a pause a new gesture picks its own direction');
  assert.deepEqual(tile.steadyWheel(0, 50, {shiftKey:true}, 1400), {dx:0, dy:50}, 'Shift-scroll is left alone');
  // Content far wider than the stage scrolls freely both ways.
  const wide = live(2344, 4833);
  wide.view = {zoom:1, x:0, y:0}; wide.fitted = false;
  assert.deepEqual(wide.steadyWheel(3, 40, {}, 1000), {dx:3, dy:40});
});
test('Fit with a mode keeps that choice; plain Fit returns to the default', () => {
  const backs = [];
  const tall = Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode:'page', fitChoice:null, fitted:true, view:{zoom:.5,x:0,y:0}, glide:0, backView:null,
    area:() => ({width:1440, height:948}), sheet:{offsetWidth:2344, offsetHeight:6441}, stage:{style:{setProperty(){}}, dataset:{}}, plane:{style:{}},
    onChange(){}, onBack:shown => backs.push(shown), stopGlide(){}, fitSize:() => ({width:2344, height:6441})});
  assert.equal(tall.fit('page'), true);
  assert.deepEqual([tall.fitChoice, tall.currentFit()], ['page', 'page']);
  assert.ok(Math.abs(tall.view.zoom - 948/6441) < 1e-9);
  assert.equal(tall.fit(), true);
  assert.deepEqual([tall.fitChoice, tall.currentFit(), tall.view.y], [null, 'width', 0]);
  assert.ok(Math.abs(tall.view.zoom - 1440/2344) < 1e-9);
  assert.deepEqual(backs, [true, true]);
});
