import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { STORAGE_KEY, COLUMNS, wrapOffsets, wrappedPosition } from '../engine.js';

const args = ['--enable-unsafe-swiftshader'];
const browser = await chromium.launch({args}).catch(() => chromium.launch({channel:'chrome',args}));
const base = process.env.TEST_URL || 'http://127.0.0.1:4400/';
const context = await browser.newContext({viewport:{width:1633,height:994},reducedMotion:'reduce',acceptDownloads:true});
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));

async function insert(text) {
  await page.locator('#key-input').evaluate((el,data) => el.dispatchEvent(new InputEvent('beforeinput', {
    inputType:'insertText',data,bubbles:true,cancelable:true,
  })),text);
}
async function saved(expected) {
  await page.waitForFunction(({key,expected}) => {
    const state = JSON.parse(localStorage.getItem(key));
    return state?.documents.find(doc => doc.id === state.activeId)?.lines.join('\n') === expected;
  },{key:STORAGE_KEY,expected});
}
async function metrics() {
  return page.evaluate(() => {
    const paper = document.querySelector('#paper');
    const css = getComputedStyle(document.documentElement);
    const pitch = parseFloat(css.getPropertyValue('--char'));
    const line = parseFloat(css.getPropertyValue('--line'));
    const width = paper.clientWidth - 2 * parseFloat(getComputedStyle(paper).paddingLeft);
    const narrow = innerWidth <= 740 || (matchMedia('(pointer: coarse)').matches && innerWidth <= 950);
    const textWidth = narrow && document.documentElement.classList.contains('has-rig') ? Math.min(width,innerWidth/2-15) : width;
    return {columns:Math.floor(textWidth/pitch),pitch,line};
  });
}
async function resize(width,height) {
  await page.setViewportSize({width,height});
  await page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}
async function checkLayout(paragraphs) {
  const {columns,pitch,line} = await metrics();
  const nodes = await page.locator('.impression').evaluateAll(els => els.map(el => ({
    text:el.textContent,row:Number(el.dataset.row),column:Number(el.dataset.column),
    x:parseFloat(el.style.left),y:parseFloat(el.style.top),
  })));
  let start = 0;
  const expected = [];
  for (const [row,text] of paragraphs.entries()) {
    const offsets = wrapOffsets(text,columns);
    Array.from(text).forEach((char,column) => {
      if (char === ' ') return;
      const [x,y] = wrappedPosition(offsets,column,columns);
      expected.push({text:char,row,column,x:x*pitch,y:(start+y)*line});
    });
    start += offsets.length;
  }
  assert.equal(nodes.length,expected.length);
  nodes.forEach((node,i) => {
    assert.equal(node.text,expected[i].text);
    assert.equal(node.row,expected[i].row);
    assert.equal(node.column,expected[i].column);
    assert(Math.abs(node.x-expected[i].x)<.01);
    assert(Math.abs(node.y-expected[i].y)<.01);
    assert(node.x < columns*pitch,'every letter fits before the right margin');
  });
  assert.equal(new Set(nodes.map(node=>`${node.x},${node.y}`)).size,nodes.length,'no overlapping letters');
}
async function fresh() {
  await page.keyboard.press('Escape');
  await page.locator('#new-sheet').click();
  await page.locator('#tear-page').click();
}

try {
  await page.goto(base);
  await page.waitForSelector('html.has-rig',{state:'attached'});
  const paragraph = 'Words should flow naturally across the page with consistent margins. '.repeat(7).trim();
  for (const machine of ['olympia','lettera','selectric']) {
    if (machine !== 'olympia') await fresh();
    await page.locator(`#machines input[value=${machine}]`).check();
    await insert(paragraph);
    await saved(paragraph);
    await checkLayout([paragraph]);
    await page.keyboard.press('Backspace');
    await saved(paragraph.slice(0,-1));
    await insert('.');
    await saved(paragraph);
    await page.reload();
    await page.waitForSelector('html.has-rig',{state:'attached'});
    await saved(paragraph);
    await checkLayout([paragraph]);
  }

  await fs.mkdir('.shots',{recursive:true});
  await page.screenshot({path:'.shots/automatic-wrap-desktop.png'});
  await resize(390,844);
  await checkLayout([paragraph]);
  await page.screenshot({path:'.shots/automatic-wrap-mobile.png'});
  await resize(1633,994);
  await checkLayout([paragraph]);

  await page.evaluate(() => {
    window.exportPositions = [];
    const translate = CanvasRenderingContext2D.prototype.translate;
    CanvasRenderingContext2D.prototype.translate = function(x,y) {
      if (this.canvas.width === 1440) window.exportPositions.push([x,y]);
      return translate.call(this,x,y);
    };
  });
  await page.keyboard.press('Escape');
  const image = page.waitForEvent('download');
  await page.locator('#save-image').click();
  const png = await image;
  const bytes = await fs.readFile(await png.path());
  assert.equal(bytes.toString('hex',0,8),'89504e470d0a1a0a');
  const positions = await page.evaluate(() => window.exportPositions);
  assert.equal(positions.length,paragraph.replaceAll(' ','').length);
  assert(positions.every(([x]) => x >= 116 && x <= 116+(COLUMNS-1)*17.7));
  assert(Math.max(...positions.map(([,y])=>y)) > 116+4*45.6,'PNG includes wrapped rows');
  const textFile = page.waitForEvent('download');
  await page.locator('#save-text').click();
  assert.equal(await fs.readFile(await (await textFile).path(),'utf8'),paragraph);
  await page.keyboard.press('Escape');

  await fresh();
  const {columns} = await metrics();
  const exact = 'x'.repeat(columns);
  await insert(exact);
  await saved(exact);
  await page.keyboard.press('Enter');
  await insert('next paragraph');
  await saved(exact+'\nnext paragraph');
  await checkLayout([exact,'next paragraph']);
  assert.equal(await page.locator('.impression[data-row="1"]').first().evaluate(el=>parseFloat(el.style.top)),30,'Enter after an exact margin adds one row');

  await fresh();
  await insert(exact+'   ');
  await saved(exact+'   ');
  await page.keyboard.press('Enter');
  await insert('next');
  await saved(exact+'   \nnext');
  await checkLayout([exact+'   ','next']);
  assert.equal(await page.locator('.impression[data-row="1"]').first().evaluate(el=>parseFloat(el.style.top)),30,'trailing spaces do not add a blank row');

  await fresh();
  const unbroken = 'q'.repeat(columns+1);
  await insert(unbroken);
  await saved(unbroken);
  await page.keyboard.press('Backspace');
  await saved(exact.replaceAll('x','q'));
  await checkLayout([unbroken.slice(0,-1)]);
  await insert('r');
  await saved(unbroken.slice(0,-1)+'r');
  await checkLayout([unbroken.slice(0,-1)+'r']);

  // Legacy explicit line breaks remain intact, while long saved paragraphs are no longer truncated.
  const legacy = {id:'legacy-wrap',number:10,created:new Date().toISOString(),lines:['An existing draft.','Its intentional second line.'],ribbons:[]};
  const long = {id:'long-wrap',number:11,created:new Date().toISOString(),lines:paragraph.match(/.{1,68}/g),ribbons:paragraph.match(/.{1,68}/g).map(line=>'s'.repeat(line.length))};
  await page.addInitScript(({key,legacy,long}) => localStorage.setItem(key,JSON.stringify({version:1,activeId:long.id,documents:[legacy,long]})),{key:STORAGE_KEY,legacy,long});
  await page.reload();
  await page.waitForSelector('html.has-rig',{state:'attached'});
  await saved(paragraph);
  await checkLayout([paragraph]);
  await page.keyboard.press('Escape');
  await page.locator('#sheets').selectOption(legacy.id);
  await saved(legacy.lines.join('\n'));
  await checkLayout(legacy.lines);

  // The simpler scene uses the same flow when WebGL cannot load.
  const fallback = await context.newPage();
  await fallback.route('**/assets/machine.mjs*',route=>route.abort());
  await fallback.goto(base);
  await fallback.locator('#key-input').evaluate((el,data)=>el.dispatchEvent(new InputEvent('beforeinput',{inputType:'insertText',data,bubbles:true,cancelable:true})),paragraph);
  await fallback.waitForFunction(({key,expected})=>{
    const state=JSON.parse(localStorage.getItem(key));
    return state?.documents.find(doc=>doc.id===state.activeId)?.lines.join('\n')===expected;
  },{key:STORAGE_KEY,expected:legacy.lines.join('\n')+paragraph});
  assert.equal(await fallback.locator('#margin-hint').textContent(),'');
  assert.deepEqual(errors,[]);
  console.log('PASS automatic word wrap on all machines, long draft restore, responsive reflow, exact-margin Enter, Backspace across wraps, wrapped PNG/text exports, legacy paragraphs and WebGL fallback');
} finally {
  await browser.close();
}
