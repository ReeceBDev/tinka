import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,readFile,writeFile,rm,access,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {main as cli} from '../cli.mjs';
import {TINKA_SECTION,TINKA_START,TINKA_END,TINKA_HISTORY_NOTICE,PREVIOUS_TINKA_SECTIONS,tinkaBlock,tinkaGuideBlock} from '../lib/project.mjs';

const [ONE_LINER,UNMARKED_0_7_6]=PREVIOUS_TINKA_SECTIONS;
const BLOCK=tinkaBlock();
const GUIDE_BLOCK=tinkaGuideBlock('design/boards');
const crlf=text=>text.replaceAll('\n','\r\n');
const exists=file=>access(file).then(()=>true,()=>false);
async function project(files,{initialized=true}={}){
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-agent-section-')));
  if(initialized){await mkdir(path.join(root,'tinka'));await writeFile(path.join(root,'tinka/project.json'),JSON.stringify({schemaVersion:1,projectLabel:path.basename(root),boards:'design/boards',repo:'bladnman/tinka'}));}
  for(const [name,content] of Object.entries(files))await writeFile(path.join(root,name),content);
  return {root,init:()=>cli(['project','init','--project',root]),instructions:()=>cli(['project','instructions','--project',root]),
    read:name=>readFile(path.join(root,name),'utf8'),done:()=>rm(root,{recursive:true,force:true})};
}

test('the managed block routes visual work and verifies the current instance concisely',()=>{
  assert.equal(BLOCK,`${TINKA_START}\n${TINKA_SECTION}\n${TINKA_END}`);
  assert.match(TINKA_START,/^<!-- tinka:start .*-->$/);
  assert.equal(TINKA_END,'<!-- tinka:end -->');
  assert(TINKA_SECTION.split('\n').length<=24);
  assert.match(TINKA_SECTION,/^## Tinka\n/);
  // When to open a board, unasked, and where the instructions are.
  assert.match(TINKA_SECTION,/Use them without being asked/);
  assert.match(TINKA_SECTION,/"Thinking together on a board" in `tinka\/app\/docs\/QUICKREF\.md`/);
  assert.match(TINKA_SECTION,/`tinka\/app\/docs\/KINDS\.md` says where/);
  // The board is added to the usual way of showing work, not substituted for it.
  assert.match(TINKA_SECTION,/add\s+it to a board as well as showing it the usual way/);
  // The link goes with every mention, also of a helper's work.
  assert.match(TINKA_SECTION,/Whenever you mention something on a board, in any message[^.]*give its own\nTinka link\./);
  assert.match(TINKA_SECTION,/never a file path or image link/);
  assert.match(TINKA_SECTION,/Links open only on this computer/);
  assert.doesNotMatch(TINKA_SECTION,/instead of/);
  assert.match(TINKA_SECTION,/\[TINKA\.md\]\(TINKA\.md\)/);
  assert.match(TINKA_SECTION,/run this project's `start` command from TINKA\.md, even if a saved URL answers/);
  assert.match(TINKA_SECTION,/Start says when it has\nchecked its address: always give the person the one it prints/);assert.doesNotMatch(TINKA_SECTION,/api\/health/);
  assert.match(TINKA_SECTION,/full path of a v22\+ one/);
});

test('setup adds the block to AGENTS.md only; CLAUDE.md is never written',async()=>{
  const agentsOnly=await project({'AGENTS.md':'# Product rules\n\nSee TINKA.md later.\n'});
  const neither=await project({});
  const claudeOnly=await project({'CLAUDE.md':'# Claude rules\n\nKeep these.'});
  try{
    await agentsOnly.init();
    assert.equal(await agentsOnly.read('AGENTS.md'),`# Product rules\n\nSee TINKA.md later.\n\n${BLOCK}\n`);
    await neither.init();
    assert.equal(await neither.read('AGENTS.md'),`${BLOCK}\n`);
    assert(!await exists(path.join(neither.root,'CLAUDE.md')));
    const message=await claudeOnly.init();
    assert.equal(await claudeOnly.read('AGENTS.md'),`${BLOCK}\n`);
    assert.equal(await claudeOnly.read('CLAUDE.md'),'# Claude rules\n\nKeep these.');
    assert.match(message,/Commit TINKA\.md, AGENTS\.md,/);
  }finally{for(const fixture of [agentsOnly,neither,claudeOnly])await fixture.done();}
});

test('the block between markers is replaced, earlier unmarked texts migrate, all else stays byte-identical',async()=>{
  const before='# Rules\n\nKeep this.\n\n',after='\n\n## Later\n\nAlso keep this.\n';
  const marked=await project({'AGENTS.md':`${before}<!-- tinka:start old note -->\n## Tinka\n\nHand edits inside.\n${TINKA_END}${after}`});
  const oneLiner=await project({'AGENTS.md':`${before}${ONE_LINER}${after}`});
  const unmarked=await project({'AGENTS.md':`${before}${UNMARKED_0_7_6}`});
  const own=await project({'AGENTS.md':`${before}## Tinka\n\nOur own board rules.\n`});
  const broken=await project({'AGENTS.md':`${before}${TINKA_START}\n## Tinka\n`});
  try{
    assert.match(await marked.instructions(),/^Updated the Tinka section in AGENTS\.md\.$/);
    assert.equal(await marked.read('AGENTS.md'),`${before}${BLOCK}${after}`);
    await oneLiner.init();
    assert.equal(await oneLiner.read('AGENTS.md'),`${before}${BLOCK}${after}`);
    await unmarked.instructions();
    assert.equal(await unmarked.read('AGENTS.md'),`${before}${BLOCK}`);
    assert.match(await own.instructions(),/older Tinka section outside the markers can be removed/);
    assert.equal(await own.read('AGENTS.md'),`${before}## Tinka\n\nOur own board rules.\n\n${BLOCK}\n`);
    assert.match(await broken.instructions(),/unmatched Tinka marker; left unchanged/);
    assert.equal(await broken.read('AGENTS.md'),`${before}${TINKA_START}\n## Tinka\n`);
    for(const fixture of [marked,oneLiner,unmarked,own]){
      const text=await fixture.read('AGENTS.md');
      assert.equal(await fixture.instructions(),'Tinka project instructions are current.');
      await fixture.init();
      assert.equal(await fixture.read('AGENTS.md'),text);
    }
  }finally{for(const fixture of [marked,oneLiner,unmarked,own,broken])await fixture.done();}
});

test('CRLF instruction files keep their line endings',async()=>{
  const fresh=await project({'AGENTS.md':crlf('# Windows rules\n\nKeep this.')});
  const upgraded=await project({'AGENTS.md':crlf(`# Windows rules\n\n${ONE_LINER}\n\n## After\n`)});
  const marked=await project({'AGENTS.md':crlf(`# Windows rules\n\n${TINKA_START}\nold\n${TINKA_END}\n`)});
  // Earlier releases appended an LF section even to CRLF files.
  const mixed=await project({'AGENTS.md':`${crlf('# Windows rules\n')}\n${ONE_LINER}\n`});
  try{
    await fresh.init();
    assert.equal(await fresh.read('AGENTS.md'),crlf(`# Windows rules\n\nKeep this.\n\n${BLOCK}\n`));
    await upgraded.init();
    assert.equal(await upgraded.read('AGENTS.md'),crlf(`# Windows rules\n\n${BLOCK}\n\n## After\n`));
    await marked.init();
    assert.equal(await marked.read('AGENTS.md'),crlf(`# Windows rules\n\n${BLOCK}\n`));
    await mixed.init();
    assert.equal(await mixed.read('AGENTS.md'),`${crlf('# Windows rules\n')}\n${BLOCK}\n`);
    for(const fixture of [fresh,upgraded,marked,mixed]){
      const text=await fixture.read('AGENTS.md');
      await fixture.init();
      assert.equal(await fixture.read('AGENTS.md'),text);
    }
  }finally{for(const fixture of [fresh,upgraded,marked,mixed])await fixture.done();}
});

test('project instructions requires a Tinka project',async()=>{
  const plain=await project({'AGENTS.md':`${ONE_LINER}\n`},{initialized:false});
  try{
    await assert.rejects(plain.instructions(),/No tinka\/project\.json/);
    assert.equal(await plain.read('AGENTS.md'),`${ONE_LINER}\n`);
  }finally{await plain.done();}
});

test('TINKA.md is marker-managed with unpinned instructions, while preserving pure-custom and mixed-custom prose',async()=>{
  const historicalStock=`## Restore on a new machine

With Node.js 22 or newer, run from the project root:

\`\`\`sh
node tinka/setup.mjs
node tinka/app/cli.mjs start --config tinka/local/config.json
\`\`\`

Setup installs the version pinned in [tinka/project.json](tinka/project.json),
checks the archive checksum, and rebuilds this machine's config using relative
project paths. Open the URL printed by start. No global skill or registry is
needed. Setup prefers a matching committed \`tinka/packages/tinka-vVERSION.zip\`
and \`.sha256\` sidecar; otherwise it needs network access, or a local ZIP and
checksum passed with \`--zip PATH --checksum PATH\`.

## Comments for you

People leave comments for you on the boards. When the user mentions notes,
comments, feedback or a review, or pastes a "Send to agent" line, run:

\`\`\`sh
node tinka/app/cli.mjs inbox --config tinka/local/config.json
\`\`\`

Work each thread: read it, use its \`refs\` to find what it points at, make the change,
then reply with what changed and mark it addressed (or ask a question). Never resolve
a person's comment; they resolve it. The agent guide's "Working your comment inbox"
has the exact calls. Before finishing any Tinka task, check the inbox once. For live
pickup, run \`inbox --watch\` in the background: it returns when a comment arrives.

## What travels with Git

Commit \`TINKA.md\`, the project's \`AGENTS.md\` pointer, \`tinka/project.json\`,
\`tinka/setup.mjs\`, \`tinka/.gitignore\`, and all of \`design/boards/\`, including
\`.tinka\` metadata and historical files. Browser-only view preferences are local.
\`tinka/app/\` and \`tinka/local/\` are ignored: setup restores the app and recreates
config, logs, and process state. Check the actual staged files; a dot folder is
not automatically ignored by Git.

Upgrade deliberately with \`node tinka/setup.mjs --version X.Y.Z\`, then review and
commit the changed version pin and its offline package when included. Setup keeps
existing board data and does not silently upgrade a checkout to the latest
release.

## Update checks

Starting this instance checks GitHub at most once per day. Its default policy is Notify:
compatible updates are announced without replacing the app. Use
\`node tinka/app/cli.mjs update --config tinka/local/config.json now\` to install
a reviewed compatible update, or replace \`now\` with \`later\` to defer for 24 hours.
\`policy auto\` opts into compatible updates; \`policy notify\` restores notifications
and \`policy off\` disables checks. Existing running instances retain their URL.

The saved \`tinka/setup.mjs\` and this custom guide are preserved during upgrades.
For an installation made with an older setup helper, use the current published
standalone \`tinka-install.mjs\` once to establish the installed-file baseline before
enabling automatic updates. App replacement does not migrate board data.`;

  const customHeader=`# Tinka in this project

This development workspace keeps its own design boards in \`design/boards\`.`;
  const customMiddle=`## How this project uses Tinka

Board \`tinka-direction\` holds visual design explorations for Tinka itself.
Never edit historical prototypes without explicit user direction.`;
  const customFooter=`## Accepted board conventions

Keep comparison notes concise and link to the exact placement.`;

  const fresh=await project({},{initialized:false});
  const pureCustom=await project({'TINKA.md':'# Our own Tinka notes\n\nKeep every word of this note.\n'},{initialized:false});
  const mixedCustom=await project({'TINKA.md':`${customHeader}\n\n${customMiddle}\n\n${historicalStock}\n\n${customFooter}\n`},{initialized:false});
  const crlfMixed=await project({'TINKA.md':crlf(`${customHeader}\n\n${historicalStock}\n`)},{initialized:false});
  const unmatchedGuide=await project({'TINKA.md':`# Notes\n\n${TINKA_START}\nBroken section\n`},{initialized:false});
  try{
    await fresh.init();
    await pureCustom.init();
    await mixedCustom.init();
    await crlfMixed.init();
    const unmatchedMessage=await unmatchedGuide.init();

    const text=await fresh.read('TINKA.md');
    assert(text.includes(TINKA_START)&&text.includes(TINKA_END));
    assert.match(text,/## Install or update Tinka/);
    assert.match(text,/When `tinka\/app\/` is already present/);
    assert.match(text,/first run creates\n`tinka\/local\/config\.json` and `design\/boards\/` automatically/);
    assert.match(text,/When `tinka\/app\/` is absent \(such as a fresh Git clone where `tinka\/app\/` is\nignored\)/);
    assert.match(text,/`node tinka\/setup\.mjs` installs or updates Tinka to the latest release/);
    assert.match(text,/## Open or return to this project's boards/);
    assert.match(text,/run this every time, even if an old URL still answers/);
    assert.match(text,/node tinka\/app\/cli\.mjs start --config tinka\/local\/config\.json/);
    assert.match(text,/canonical config path, boards root\nand project label/);
    assert.match(text,/remembered port was occupied and selects a new URL/);
    assert.match(text,/### Tinkas vs\. Tinka tools\n/);
    assert.match(text,/`item\.create`\. Short words go straight on the board\./);
    assert.match(text,/"Thinking together on a board" in the quick reference/);
    assert.match(text,/`linkPath` and `startCommand` without a full `link`/);
    assert.match(text,/## Give the link\n\nWhenever you mention something that is on a board, give its Tinka link/);
    assert.match(text,/node tinka\/app\/cli\.mjs item shot ITEM_ID --config tinka\/local\/config\.json --out \/absolute\/shot\.png/);
    assert.match(text,/node tinka\/app\/cli\.mjs board overview BOARD_ID --config tinka\/local\/config\.json --out/);
    assert.match(text,/`--width 390` for a phone-sized page/);
    assert.match(text,/## Comments for you\n/);
    assert.match(text,/node tinka\/app\/cli\.mjs inbox --config tinka\/local\/config\.json/);
    assert.match(text,/Never resolve\na person's comment/);
    assert.match(text,/Before finishing any Tinka task, check the inbox once\./);
    assert.match(text,/read the installed app's\n\[quick reference\]\(tinka\/app\/docs\/QUICKREF\.md\)/);
    assert.doesNotMatch(text,/Before editing boards, read their/);
    assert.match(text,/run `inbox --watch` in the background/);
    assert.match(text,/Tinka checks once a day for newer releases/);
    assert.match(text,/To update a running or installed copy at any time, run\n`node tinka\/app\/cli\.mjs update --config tinka\/local\/config\.json` \(or\n`node tinka\/setup\.mjs`\)/);
    assert.match(text,/Do not copy version numbers or checksums into this file:\n`tinka\/app\/INSTALLATION\.json` records the local installation\./);
    assert.doesNotMatch(text,/pinned|--version X\.Y\.Z|tinka\/packages\//i);
    assert.doesNotMatch(text,/\d+\.\d+\.\d+/);

    // Pure-custom TINKA.md keeps 100% of custom prose and appends the managed block once.
    const pureResult=await pureCustom.read('TINKA.md');
    assert.equal(pureResult,`# Our own Tinka notes\n\nKeep every word of this note.\n\n${GUIDE_BLOCK}\n`);
    await pureCustom.init();
    assert.equal(await pureCustom.read('TINKA.md'),pureResult);

    // Mixed-custom strips ONLY verbatim historical stock sections and preserves 100% of custom sections.
    const mixedResult=await mixedCustom.read('TINKA.md');
    assert.equal(mixedResult,`${customHeader}\n\n${customMiddle}\n\n${GUIDE_BLOCK}\n\n${customFooter}\n`);
    assert.doesNotMatch(mixedResult,/pinned|--version X\.Y\.Z/i);
    await mixedCustom.init();
    assert.equal(await mixedCustom.read('TINKA.md'),mixedResult);

    // CRLF endings are preserved when migrating TINKA.md.
    assert.equal(await crlfMixed.read('TINKA.md'),crlf(`${customHeader}\n\n${GUIDE_BLOCK}\n`));

    // Unmatched markers fail safe without clobbering.
    assert.match(unmatchedMessage,/TINKA\.md has an unmatched Tinka marker/);
    assert.equal(await unmatchedGuide.read('TINKA.md'),`# Notes\n\n${TINKA_START}\nBroken section\n`);
  }finally{
    for(const fixture of [fresh,pureCustom,mixedCustom,crlfMixed,unmatchedGuide])await fixture.done();
  }
});

test('an older marked TINKA.md section is replaced by the quick-reference wording',async()=>{
  // The 1.12-1.13 text sent agents to read AGENT.md and PROTOCOL.md before any board edit.
  const older=`${TINKA_START}\n## Open or return to this project's boards\n\nBefore editing boards, read their \`AGENTS.md\` and the installed app's\n[agent guide](tinka/app/docs/AGENT.md) and [protocol](tinka/app/docs/PROTOCOL.md).\n${TINKA_END}`;
  const marked=await project({'TINKA.md':`# Our notes\n\n${older}\n\n## Ours\n\nKeep this.\n`});
  try{
    await marked.init();
    const text=await marked.read('TINKA.md');
    assert.equal(text,`# Our notes\n\n${GUIDE_BLOCK}\n\n## Ours\n\nKeep this.\n`);
    assert.match(text,/tinka\/app\/docs\/QUICKREF\.md/);
  }finally{await marked.done();}
});

test('old app history outside the TINKA.md markers prints one notice and is never changed',async()=>{
  const sha='8a298b32fe2085a635a3e9f46b486d4f56216f66c5781c77b15e9b5f674411d7';
  const history=`## Local candidate · 0.6.5\n\nZIP SHA-256:\n\`${sha}\`.\n`;
  const older=`${TINKA_START}\n## Open or return to this project's boards\n\nOlder text.\n${TINKA_END}`;
  const cases=[
    ['checksum',`# Notes\n\n${GUIDE_BLOCK}\n\n${history}`,true],
    ['package name, older block',`# Notes\n\n${older}\n\n## Published\n\nKept tinka/packages/tinka-v0.7.10.zip for restore.\n`,true],
    ['clean',`# Notes\n\n${GUIDE_BLOCK}\n\n## Ours\n\nOffline bundles stay in tinka/packages/. Commit ${sha.slice(0,40)}.\n`,false],
    ['pointer only',`# Notes\n\n${GUIDE_BLOCK}\n\nPast app versions, checksums and upgrade notes are in [tinka/HISTORY.md](tinka/HISTORY.md).\n`,false]
  ];
  const outsideOf=text=>{const from=text.indexOf(TINKA_START),to=text.indexOf(TINKA_END)+TINKA_END.length;return [text.slice(0,from),text.slice(to)];};
  for(const [name,content,expected] of cases){
    const fixture=await project({'TINKA.md':content});
    try{
      const message=await fixture.init();
      const notices=message.split('\n').filter(line=>line.includes('Moving old history out of TINKA.md'));
      assert.equal(notices.length,expected?1:0,`${name}: ${message}`);
      if(expected)assert.equal(notices[0],TINKA_HISTORY_NOTICE);
      const after=await fixture.read('TINKA.md');
      assert.deepEqual(outsideOf(after),outsideOf(content),`${name}: bytes outside the markers changed`);
      assert(after.includes(GUIDE_BLOCK),name);
    }finally{await fixture.done();}
  }
  // A file with history but no complete marker pair stays silent and untouched.
  const unmatched=await project({'TINKA.md':`# Notes\n\n${TINKA_START}\n${history}`});
  try{
    assert.doesNotMatch(await unmatched.init(),/Moving old history/);
    assert.equal(await unmatched.read('TINKA.md'),`# Notes\n\n${TINKA_START}\n${history}`);
  }finally{await unmatched.done();}
});
