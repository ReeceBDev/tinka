// Runs the browser scripts, some of them side by side, and says at the end which failed.
// Every tests/*browser.mjs belongs to the run by itself, so a new one can't be forgotten;
// one that must stay out is named in `skipped` with the reason, and printed every time.
//
//   node tests/run-browser.mjs                 all of them
//   node tests/run-browser.mjs undo clipboard  those with one of these words in the name
//   TINKA_BROWSER_JOBS=1                       one after the other (default 3)
import {readdir} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), words = process.argv.slice(2);
const jobs = Math.max(1,Number(process.env.TINKA_BROWSER_JOBS) || 3), limit = 300_000;
const skipped = {};
// The longest first, so that none of them is left running alone at the end.
const long = ['workspace-browser.mjs','browser.mjs','text-autofit-browser.mjs'];
const names = (await readdir(here)).filter(name => /(^|-)browser\.mjs$/.test(name) && name !== path.basename(fileURLToPath(import.meta.url)))
  .filter(name => !words.length || words.some(word => name.includes(word)))
  .sort((a,b) => (long.indexOf(b) >= 0) - (long.indexOf(a) >= 0) || a.localeCompare(b));
const queue = names.filter(name => !Object.hasOwn(skipped,name)), failed = [], started = Date.now();
if (!queue.length) { console.error('No browser script has that name.'); process.exit(1); }

const run = name => new Promise(resolve => {
  const child = spawn(process.execPath,[path.join(here,name)],{stdio:['ignore','pipe','pipe'],env:process.env}), begun = Date.now();
  let output = '', late = false;
  for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk => { output = (output + chunk).slice(-20_000); });
  const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); },limit);
  child.on('close',code => {
    clearTimeout(timer);
    const seconds = ((Date.now() - begun) / 1000).toFixed(0);
    if (code === 0) console.log(`ok    ${name} (${seconds} s)`);
    else { failed.push(name); console.log(`FAIL  ${name} (${late ? `stopped after ${seconds} s` : `${seconds} s`})\n${output.trimEnd().replace(/^/gm,'      ')}`); }
    resolve();
  });
});
await Promise.all(Array.from({length:Math.min(jobs,queue.length)},async () => { while (queue.length) await run(queue.shift()); }));

for (const [name,why] of Object.entries(skipped)) if (names.includes(name)) console.log(`left out  ${name}: ${why}`);
const count = names.filter(name => !Object.hasOwn(skipped,name)).length;
console.log(`${count - failed.length} of ${count} browser scripts passed in ${((Date.now() - started) / 1000).toFixed(0)} s.${failed.length ? ` Failed: ${failed.join(', ')}` : ''}`);
process.exitCode = failed.length ? 1 : 0;
