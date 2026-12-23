import {mkdir,readFile,writeFile,appendFile,realpath,rename,rm,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {loadConfig} from './config.mjs';
import {isInside} from './paths.mjs';

const appRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function readOptional(file){try{return await readFile(file,'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function readOptionalBytes(file){try{return await readFile(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}}
async function createOnly(file,content){try{await writeFile(file,content,{flag:'wx'});return true;}catch(error){if(error.code==='EEXIST')return false;throw error;}}
async function canonicalFuturePath(input){
  const absolute=path.resolve(input);
  try{return await realpath(absolute);}catch(error){if(error.code!=='ENOENT')throw error;const parent=path.dirname(absolute);if(parent===absolute)throw error;return path.join(await canonicalFuturePath(parent),path.basename(absolute));}
}
async function resolveProjectBoards(root,directory,boards){
  if(typeof boards!=='string'||!boards.trim()||boards.includes('\0')||boards.includes('\\')||/^[A-Za-z]:/.test(boards)||path.isAbsolute(boards)||boards.split('/').includes('..')){
    throw new Error('Project boards must use a relative path inside the project, outside tinka/. Use init --config for external boards.');
  }
  const boardsLexical=path.resolve(root,boards);
  if(boardsLexical===root||!isInside(root,boardsLexical)||isInside(directory,boardsLexical)||isInside(boardsLexical,directory)){
    throw new Error('Project boards must use a relative path inside the project, outside tinka/. Use init --config for external boards.');
  }
  let cursor=root;
  for(const segment of path.relative(root,boardsLexical).split(path.sep)){
    const next=path.join(cursor,segment);
    const info=await statOptional(next);
    if(!info){cursor=next;continue;}
    if(info.isSymbolicLink()){
      const target=await realpath(next).catch(()=>null);
      if(!target||target===root||!isInside(root,target)||isInside(directory,target)||isInside(target,directory)){
        throw new Error('Project boards must remain inside this checkout, outside tinka/.');
      }
      cursor=target;
    }else if(!info.isDirectory()){
      throw new Error('Project boards path must be a directory.');
    }else{
      const actual=await realpath(next);
      if(actual===root||!isInside(root,actual)||isInside(directory,actual)||isInside(actual,directory)){
        throw new Error('Project boards must remain inside this checkout, outside tinka/.');
      }
      cursor=actual;
    }
  }
  return cursor;
}
async function statOptional(file){try{return await lstat(file);}catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}}

async function atomicWrite(file,content,{mode}={}){
  const temporary=`${file}.${randomUUID()}.tmp`;
  try{
    await writeFile(temporary,content,{flag:'wx',...(mode!==undefined?{mode}:{})});
    await rename(temporary,file);
  }finally{await rm(temporary,{force:true});}
}

// The Tinka-managed block in the project-root AGENTS.md, which Codex, Claude Code
// and other agents read. Tinka never writes any other instruction file besides
// AGENTS.md and TINKA.md. Setup, installs, updates and portable starts replace
// everything between the markers; bytes outside them are never changed.
export const TINKA_START='<!-- tinka:start - managed by Tinka; changes between these markers are replaced -->';
export const TINKA_END='<!-- tinka:end -->';
// Unmarked text written by 0.7.6 (and the marked text of 0.7.7-0.7.8). When the
// section changes, give TINKA_SECTION a new literal and keep unmarked earlier
// texts in PREVIOUS_TINKA_SECTIONS.
const SECTION_0_7_6=`## Tinka

Visual work in this project belongs on its Tinka boards. When you make something for the
user to look at (designs, mockups, images, illustrations, diagrams, prototypes, alternatives
to compare, screenshots for review), add it to a board and give the user the board link
instead of presenting it as a separate file, hosted page or browser preview. If the user
asks for a particular file, format or destination, provide that as asked. Read
[TINKA.md](TINKA.md) for which board to use, how to add work and how to start or restore Tinka.`;
// 0.7.9: the board is added to, not substituted for, the usual way of showing
// work, because board links open only on this computer.
const SECTION_0_7_9=`## Tinka

Visual work in this project belongs on its Tinka boards, where it can be found again. When you
make something for the user to look at (designs, mockups, images, illustrations, diagrams,
prototypes, alternatives to compare, screenshots for review), add it to a board and give the
user the board link as well as showing it the way you otherwise would, such as sending the same
image or file in the conversation. Board links open only on this computer. Read
[TINKA.md](TINKA.md) for which board to use, how to add work and how to start or restore Tinka.`;
// Read by every agent before anything else: when to open a board, and the link rule.
export const TINKA_SECTION=`## Tinka

This project has Tinka boards. Use them without being asked:
- **Thinking together** (a brainstorm, a plan, a choice, "help me think"): once there are two or three
  ideas worth keeping, open a board and keep it true as you talk: one big sentence, one picture you
  make, three points at most. First read "Thinking together on a board" in \`tinka/app/docs/QUICKREF.md\`.
- **Anything to look at** (designs, mockups, images, diagrams, prototypes, screenshots for review): add
  it to a board as well as showing it the usual way. \`tinka/app/docs/KINDS.md\` says where.

Never make a wall of sticky notes. Say less, bigger, with a picture.

Whenever you mention something on a board, in any message, old or new, yours or a helper's, give its own
Tinka link. Show pictures in the chat with their links, never a file path or image link instead. Helpers
hand back links; pass them on. Not on a board yet? Add it, or say so. Links open only on this computer:
if the user may be away, send the picture and say that.
Read [TINKA.md](TINKA.md) for which board to use, how to add work, find a link, and install or restore Tinka.

When returning to boards, run this project's \`start\` command from TINKA.md, even if a saved URL answers.
If \`node\` fails or prints nothing, use the full path of a v22+ one:
\`find ~/.nvm /opt/homebrew/bin /usr/local/bin -path '*bin/node'\`. Start says when it has
checked its address: always give the person the one it prints. Never stop or change another instance.`;
// Unmarked texts generated by earlier releases (0.3.0-0.7.5, then 0.7.6), without
// their final line ending. Each is replaced in place by the managed block.
export const PREVIOUS_TINKA_SECTIONS=[
  "## Tinka\n\nRead [TINKA.md](TINKA.md) before working with this project's Tinka boards. It identifies the boards and explains how to restore the pinned app on a new machine without a skill.",
  SECTION_0_7_6
];
export const tinkaBlock=(eol='\n')=>[TINKA_START,TINKA_SECTION,TINKA_END].join('\n').replaceAll('\n',eol);

export function tinkaGuideIntro(boards){
  return `# Tinka in this project

This project's boards are in \`${boards}\`. Their manifests, experiments, assets,
handoffs and disk notes are durable project material. Keep them in version control,
including each board's \`.state/notes.json\`. Check your project's ignore rules.
The boards can be read and edited without installing a skill or running Tinka.`;
}

export function tinkaGuideSection(boards){
  return `## Install or update Tinka

When \`tinka/app/\` is already present (for example, pre-installed in a new project
from a template without \`tinka/local/\`), start Tinka directly—first run creates
\`tinka/local/config.json\` and \`${boards}/\` automatically from
[tinka/project.json](tinka/project.json) without running \`node tinka/setup.mjs\`:

\`\`\`sh
node tinka/app/cli.mjs start --config tinka/local/config.json
\`\`\`

If \`node\` fails or prints nothing, use the full path of a v22+ one:
\`find ~/.nvm /opt/homebrew/bin /usr/local/bin -path '*bin/node'\`.

When \`tinka/app/\` is absent (such as a fresh Git clone where \`tinka/app/\` is
ignored), or to install or update Tinka from the project root with Node.js 22 or
newer, run:

\`\`\`sh
node tinka/setup.mjs
node tinka/app/cli.mjs start --config tinka/local/config.json
\`\`\`

\`node tinka/setup.mjs\` installs or updates Tinka to the latest release, verifies
its archive checksum, and prepares this machine's local config using relative
project paths from [tinka/project.json](tinka/project.json). Open the URL printed
by start. No global skill or registry is needed. For a local candidate build, pass
\`--zip PATH --checksum PATH\`.

\`tinka/app/\` and \`tinka/local/\` are not committed to Git. When \`tinka/app/\` is
absent on a new project with empty boards, that is normal and nothing was lost:
tell the user you are installing Tinka, not that it is missing. Say you are
restoring it only when the project clearly used Tinka before: its boards already
hold work (after cloning to another machine, say), or its app folder was removed.

## Open or return to this project's boards

From this project root, run this every time, even if an old URL still answers:

\`\`\`sh
node tinka/app/cli.mjs start --config tinka/local/config.json
\`\`\`

When \`tinka/app/\` is already present without \`tinka/local/\`, first run creates
\`tinka/local/config.json\` and \`${boards}/\` automatically from \`tinka/project.json\`.
Use the actual URL printed by start. A saved URL or port is not project identity:
another project may use it after this instance stops. When start says the address is
checked, no further check is needed; otherwise check that \`URL/api/health\` matches
this machine's canonical config path, boards root
and project label. Start reuses only this config's verified owned instance.
If it reports that the remembered port was occupied and selects a new URL, tell the
user the port changed, explain that something was using the old one, and share the
new URL. The chosen port is saved for next time. Never stop or reconfigure another
instance to free a port; a fixed-port collision needs a deliberate config choice.

If a Tinka command says it runs inside a sandbox, or that a sandbox refused something,
run the command it names outside the sandbox: ask for permission with the plain
question it gives, or ask the person to run it in their own terminal. Never answer with
a foreground \`serve\` in the sandbox; it stops when your command or turn ends.

Always give the person the address start printed, with any returned \`linkPath\` added.
If you could not check it from inside the sandbox, say so; never leave it out.
If Tinka still runs inside the sandbox, say that the address can stop working, and
give the command too.

Before working on boards, read the installed app's
[quick reference](tinka/app/docs/QUICKREF.md); it covers starting Tinka, boards,
items, status, previews, drawing tools, pictures and comments. Open the
[agent guide](tinka/app/docs/AGENT.md) or [protocol](tinka/app/docs/PROTOCOL.md)
only for the tasks its last section names, and a board's \`AGENTS.md\` only if it
has one. This project's boards are in \`${boards}/\`; resource-root paths are
relative to \`${boards}/.tinka\`.
If \`tinka/app/\` is not installed here yet, run \`node tinka/setup.mjs\` to install or restore it, or use the board's portable instructions.
Preserve earlier rounds, stable IDs, assets and notes. Record actual project
requirements, such as which board is the accepted style guide, in project guidance.

### Tinkas vs. Tinka tools

Real work (images, HTML prototypes, PDFs, videos, long docs, links) is an item:
\`item.create\`. Short words go straight on the board. To think something through with
the user, follow "Thinking together on a board" in the quick reference. To add to a
board, [KINDS.md](tinka/app/docs/KINDS.md) says where things go.

## Give the link

Whenever you mention something that is on a board, give its Tinka link: the \`link\`
from the call that made it, or
\`node tinka/app/cli.mjs link FILE_OR_TITLE --config tinka/local/config.json\`.
It opens the work full size, and leaving it lands on its place on the board. For a
board, or words drawn on one, give the board's link. In chat, write the link under the
picture: \`[Pricing A](link)\`. When you brief a helper, ask for the Tinka link of
everything it makes or changes. If the user may be on another device, send the picture
and say the link opens on this computer:

\`\`\`sh
node tinka/app/cli.mjs item shot ITEM_ID --config tinka/local/config.json --out /absolute/shot.png
node tinka/app/cli.mjs board overview BOARD_ID --config tinka/local/config.json --out /absolute/board.png
\`\`\`

\`item shot\` saves one item's own content (\`--width 390\` for a phone-sized page);
\`board overview\` saves a whole board. Both print the link first and need Tinka running.
If a tool returns \`linkPath\` and \`startCommand\` without a full \`link\`, the change
was saved but the server could not be verified. Run that command, verify the actual
URL it prints as above, then append the relative \`linkPath\` (or each \`linkPaths\`
entry). Share that verified full link; do not substitute an old saved URL.

## Comments for you

People leave comments for you on the boards. When the user mentions notes,
comments, feedback or a review, or pastes a "Send to agent" line, run:

\`\`\`sh
node tinka/app/cli.mjs inbox --config tinka/local/config.json
\`\`\`

Work each thread: read it, use its \`refs\` to find what it points at, make the change,
then reply with what changed and mark it addressed (or ask a question). Never resolve
a person's comment; they resolve it. The quick reference has the exact calls.
Before finishing any Tinka task, check the inbox once. For live
pickup, run \`inbox --watch\` in the background: it returns when a comment arrives.

## What travels with Git

Commit \`TINKA.md\`, the project's \`AGENTS.md\` Tinka section, \`tinka/project.json\`,
\`tinka/setup.mjs\`, \`tinka/.gitignore\`, and all of \`${boards}/\`, including disk
notes. Browser-only view preferences are local. \`tinka/app/\` and \`tinka/local/\`
are ignored: setup installs the app and recreates config, logs and process state.
A dot folder is not automatically ignored by Git; verify the actual staged files.

Run the normal start command whenever returning to boards, including when the server
is already running. Tinka checks once a day for newer releases and returns the
verified URL. Default \`notify\` announces each new release once in the UI and CLI.
To update a running or installed copy at any time, run
\`node tinka/app/cli.mjs update --config tinka/local/config.json\` (or
\`node tinka/setup.mjs\`), \`update later\` (24h), \`update check\`, \`update status\`, or
\`update policy notify|auto|off\` with the same config. Choose \`auto\` only with the
owner's explicit consent; it installs compatible same-major releases before a
stopped start and pauses for major updates. Preferences stay in ignored
\`tinka/local/updates.json\`.

Do not copy version numbers or checksums into this file:
\`tinka/app/INSTALLATION.json\` records the local installation.`;
}

export const tinkaGuideBlock=(boards,eol='\n')=>[TINKA_START,tinkaGuideSection(boards),TINKA_END].join('\n').replaceAll('\n',eol);

// Exact verbatim ## sections emitted by historical Tinka templates (0.2.0..1.11.0).
// Custom sections are never edited or regex-matched; only exact stock sections are replaced.
function historicalGuideSections(boards){
  const restoreBase=`## Restore on a new machine

With Node.js 22 or newer, run from the project root:

\`\`\`sh
node tinka/setup.mjs
node tinka/app/cli.mjs start --config tinka/local/config.json
\`\`\`

Setup installs the version pinned in [tinka/project.json](tinka/project.json),
verifies its archive checksum, and rebuilds this machine's config using relative
project paths. Open the URL printed by start. No global skill or registry is needed.
Setup first uses a matching committed \`tinka/packages/tinka-vVERSION.zip\` and
its \`.sha256\` sidecar when present. Otherwise it needs network access, or a
local ZIP and checksum passed with \`--zip PATH --checksum PATH\`.`;

  const restore020=`## Restore on a new machine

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
checksum passed with \`--zip PATH --checksum PATH\`.`;

  const beforeBoards030=`Before editing boards, read their \`AGENTS.md\` and the installed app's
[agent guide](tinka/app/docs/AGENT.md) and [protocol](tinka/app/docs/PROTOCOL.md).
If the app is absent, restore it or use the board's portable instructions.
Preserve earlier rounds, stable IDs, assets and notes. Record actual project
requirements, such as which board is the accepted style guide, in project guidance.`;

  const beforeBoards073=`Before editing boards, read their \`AGENTS.md\` and the installed app's
[agent guide](tinka/app/docs/AGENT.md) and [protocol](tinka/app/docs/PROTOCOL.md).
The agent guide explains how to make important work visible at a useful size,
including how to show representative work from a nested board on its parent.
If the app is absent, restore it or use the board's portable instructions.
Preserve earlier rounds, stable IDs, assets and notes. Record actual project
requirements, such as which board is the accepted style guide, in project guidance.`;

  const beforeBoards077=`Before editing boards, read their \`AGENTS.md\` and the installed app's
[agent guide](tinka/app/docs/AGENT.md) and [protocol](tinka/app/docs/PROTOCOL.md).
The agent guide explains how to show visual work on a board at a useful size,
including how to show representative work from a nested board on its parent.
If the app is absent, restore it or use the board's portable instructions.
Preserve earlier rounds, stable IDs, assets and notes. Record actual project
requirements, such as which board is the accepted style guide, in project guidance.`;

  const open130=`## Open or return to this project's boards

From this project root, run this every time, even if an old URL still answers:

\`\`\`sh
node tinka/app/cli.mjs start --config tinka/local/config.json
\`\`\`

Use the actual URL printed by start. A saved URL or port is not project identity:
another project may use it after this instance stops. Before sharing a board link,
verify \`URL/api/health\` matches this machine's canonical config path, boards root
and project label. Start reuses only this config's verified owned instance.
If it reports that the remembered port was occupied and selects a new URL, tell the
user the port changed, explain that something was using the old one, and share the
new URL. The chosen port is saved for next time. Never stop or reconfigure another
instance to free a port; a fixed-port collision needs a deliberate config choice.

${beforeBoards077}`;

  const share0717=`## Share what you add or change

Give the user the Tinka link to exactly what you added or changed. Tool results
that change a board carry it as \`link\`; it opens that item on its board, so the
user can review and decide fast. Board links open only on this computer, so when
the user may be away (on a phone, say) or just needs to see the work, also send a
picture with the link:

\`\`\`sh
node tinka/app/cli.mjs item shot ITEM_ID --config tinka/local/config.json --out /absolute/shot.png
node tinka/app/cli.mjs board overview BOARD_ID --config tinka/local/config.json --out /absolute/board.png
\`\`\`

\`item shot\` saves one item's own content (\`--width 390\` for a phone-sized page) and
prints its link; \`board overview\` saves a whole board. Both need Tinka running.`;

  const share130=`${share0717}
If a tool returns \`linkPath\` and \`startCommand\` without a full \`link\`, the change
was saved but the server could not be verified. Run that command, verify the actual
URL it prints as above, then append the relative \`linkPath\` (or each \`linkPaths\`
entry). Share that verified full link; do not substitute an old saved URL.`;

  const comments110=`## Comments for you

People leave comments for you on the boards. When the user mentions notes,
comments, feedback or a review, or pastes a "Send to agent" line, run:

\`\`\`sh
node tinka/app/cli.mjs inbox --config tinka/local/config.json
\`\`\`

Work each thread: read it, use its \`refs\` to find what it points at, make the change,
then reply with what changed and mark it addressed (or ask a question). Never resolve
a person's comment; they resolve it. The agent guide's "Working your comment inbox"
has the exact calls. Before finishing any Tinka task, check the inbox once.`;

  const comments120=`${comments110} For live
pickup, run \`inbox --watch\` in the background: it returns when a comment arrives.`;

  const gitHeaderPointer=`## What travels with Git

Commit \`TINKA.md\`, the project's \`AGENTS.md\` pointer, \`tinka/project.json\`,
\`tinka/setup.mjs\`, \`tinka/.gitignore\`, and all of \`${boards}/\`, including disk
notes. Browser-only view preferences are local. \`tinka/app/\` and \`tinka/local/\`
are ignored: setup restores the app and recreates config, logs and process state.
A dot folder is not automatically ignored by Git; verify the actual staged files.
An app can also be vendored deliberately if offline restoration is required.`;

  const gitHeaderSection=`## What travels with Git

Commit \`TINKA.md\`, the project's \`AGENTS.md\` Tinka section, \`tinka/project.json\`,
\`tinka/setup.mjs\`, \`tinka/.gitignore\`, and all of \`${boards}/\`, including disk
notes. Browser-only view preferences are local. \`tinka/app/\` and \`tinka/local/\`
are ignored: setup restores the app and recreates config, logs and process state.
A dot folder is not automatically ignored by Git; verify the actual staged files.
An app can also be vendored deliberately if offline restoration is required.`;

  const gitUpgrade=`Upgrade deliberately with \`node tinka/setup.mjs --version X.Y.Z\`, then review
and commit the changed version pin. Setup preserves existing boards and notes;
it never silently upgrades a checkout to the latest release.`;

  const gitDaily0516=`Run the normal start command whenever returning to boards, including when the server
is already running. Installed apps check for updates at most once daily and return
the verified URL. Default notify announces each new release once. Use
\`node tinka/app/cli.mjs update now --config tinka/local/config.json\`,
\`update later\` (24h), or \`update policy notify|auto|off\` with the same config.
Choose auto only with the owner's explicit personal consent; it installs eligible
compatible releases before a stopped start and never interrupts a running board.
Preferences stay in ignored \`tinka/local/updates.json\`. Read the installed agent
guide for compatibility, older-receipt bootstrap and recovery details.`;

  const gitDaily100=`Run the normal start command whenever returning to boards, including when the server
is already running. Installed apps check for updates at most once daily and return
the verified URL. Default notify announces each new release once. Use
\`node tinka/app/cli.mjs update now --config tinka/local/config.json\`,
\`update later\` (24h), or \`update policy notify|auto|off\` with the same config.
Choose auto only with the owner's explicit personal consent; it installs eligible
compatible releases before a stopped start and never interrupts a running board.
When Tinka reports a major update, tell the user and ask before installing; only
after they agree, run the \`update now --major\` command the notice gives.
Preferences stay in ignored \`tinka/local/updates.json\`. Read the installed agent
guide for compatibility, older-receipt bootstrap and recovery details.`;

  const gitNoCopy=`Do not copy version numbers or checksums into this file: \`tinka/project.json\`
and \`tinka/packages/*.sha256\` are the record.`;

  const git020=`## What travels with Git

Commit \`TINKA.md\`, the project's \`AGENTS.md\` pointer, \`tinka/project.json\`,
\`tinka/setup.mjs\`, \`tinka/.gitignore\`, and all of \`${boards}/\`, including
\`.tinka\` metadata and historical files. Browser-only view preferences are local.
\`tinka/app/\` and \`tinka/local/\` are ignored: setup restores the app and recreates
config, logs, and process state. Check the actual staged files; a dot folder is
not automatically ignored by Git.

Upgrade deliberately with \`node tinka/setup.mjs --version X.Y.Z\`, then review and
commit the changed version pin and its offline package when included. Setup keeps
existing board data and does not silently upgrade a checkout to the latest
release.`;

  const updateChecks0516=`## Update checks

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

  return new Set([
    restoreBase,
    restore020,
    `${restoreBase}\n\n${beforeBoards030}`,
    `${restoreBase}\n\n${beforeBoards073}`,
    `${restoreBase}\n\n${beforeBoards077}`,
    open130,
    share0717,
    share130,
    comments110,
    comments120,
    git020,
    `${gitHeaderPointer}\n\n${gitUpgrade}`,
    `${gitHeaderPointer}\n\n${gitDaily0516}\n\n${gitUpgrade}`,
    `${gitHeaderSection}\n\n${gitDaily0516}\n\n${gitUpgrade}`,
    `${gitHeaderSection}\n\n${gitDaily100}\n\n${gitUpgrade}`,
    `${gitHeaderSection}\n\n${gitDaily100}\n\n${gitUpgrade}\n${gitNoCopy}`,
    updateChecks0516,
  ]);
}

function splitMarkdownSections(text){
  const lines=text.split('\n');
  const sections=[];
  let current=[],fence=null;
  for(const line of lines){
    const fenceMatch=/^(`{3,}|~{3,})/.exec(line);
    if(fenceMatch){
      if(!fence)fence=fenceMatch[1][0].repeat(fenceMatch[1].length);
      else if(line.startsWith(fence[0].repeat(fence.length))&&line.trim()===line.match(/^[`~]+/)[0])fence=null;
    }else if(!fence&&/^## [^\n]/.test(line)){
      sections.push(current.join('\n'));
      current=[line];
      continue;
    }
    current.push(line);
  }
  sections.push(current.join('\n'));
  return sections;
}

const variants=text=>['\r\n','\n'].map(eol=>({eol,bytes:Buffer.from(text.replaceAll('\n',eol))}));
// A whole-line occurrence: at a line start and followed by a line ending or EOF.
function findLines(bytes,needle){
  for(let at=bytes.indexOf(needle);at>=0;at=bytes.indexOf(needle,at+1)){
    const next=bytes[at+needle.length];
    if((at===0||bytes[at-1]===10)&&(next===undefined||next===10||next===13))return at;
  }
  return -1;
}
const START_LINE=/^<!-- tinka:start\b[^\r\n]*/m,END_LINE=/^<!-- tinka:end -->[ \t]*(?=\r?\n|$)/m;
// Adds or replaces the managed block, preserving every byte outside it.
// With write:false it only reports what it would do.
async function applyTinkaSection(file,{write=true}={}){
  const bytes=await readOptionalBytes(file);
  const save=async content=>{if(write)await atomicWrite(file,content);};
  if(bytes===null||!bytes.length){await save(`${tinkaBlock()}\n`);return 'added';}
  const text=bytes.toString('latin1'); // one character per byte keeps offsets exact
  const start=START_LINE.exec(text);
  if(start){
    const end=END_LINE.exec(text.slice(start.index));
    if(!end)return 'unmatched';
    const from=start.index,to=start.index+end.index+end[0].length;
    const block=Buffer.from(tinkaBlock(text[from+start[0].length]==='\r'?'\r\n':'\n'));
    if(bytes.subarray(from,to).equals(block))return 'current';
    await save(Buffer.concat([bytes.subarray(0,from),block,bytes.subarray(to)]));
    return 'updated';
  }
  if(END_LINE.test(text))return 'unmatched';
  for(const previous of PREVIOUS_TINKA_SECTIONS)for(const {eol,bytes:old} of variants(previous)){
    const at=findLines(bytes,old);
    if(at>=0){await save(Buffer.concat([bytes.subarray(0,at),Buffer.from(tinkaBlock(eol)),bytes.subarray(at+old.length)]));return 'updated';}
  }
  const eol=text.includes('\r\n')?'\r\n':'\n';
  const ending=bytes.at(-1)===10?'':eol;
  await save(Buffer.concat([bytes,Buffer.from(`${ending}${eol}${tinkaBlock(eol)}${eol}`)]));
  return /^## Tinka[ \t]*\r?$/m.test(text)?'added-beside-own':'added';
}

export async function applyTinkaGuide(file,boards,{write=true}={}){
  const bytes=await readOptionalBytes(file);
  const save=async content=>{if(write)await atomicWrite(file,content);};
  if(bytes===null||!bytes.length){
    await save(`${tinkaGuideIntro(boards)}\n\n${tinkaGuideBlock(boards)}\n`);
    return 'added';
  }
  const raw=bytes.toString('latin1');
  const start=START_LINE.exec(raw);
  if(start){
    const end=END_LINE.exec(raw.slice(start.index));
    if(!end)return 'unmatched';
    const from=start.index,to=start.index+end.index+end[0].length;
    const block=Buffer.from(tinkaGuideBlock(boards,raw[from+start[0].length]==='\r'?'\r\n':'\n'));
    if(bytes.subarray(from,to).equals(block))return 'current';
    await save(Buffer.concat([bytes.subarray(0,from),block,bytes.subarray(to)]));
    return 'updated';
  }
  if(END_LINE.test(raw))return 'unmatched';
  const eol=raw.includes('\r\n')?'\r\n':'\n';
  const utf8=bytes.toString('utf8').replaceAll('\r\n','\n');
  const [preamble,...sections]=splitMarkdownSections(utf8);
  const known=historicalGuideSections(boards);
  const kept=[];
  let inserted=false,removed=0;
  for(const section of sections){
    if(known.has(section.trim())){
      removed++;
      if(!inserted){kept.push(`${tinkaGuideBlock(boards,'\n')}\n`);inserted=true;}
    }else kept.push(section);
  }
  if(removed>0){
    const pieces=[];
    if(preamble.trim())pieces.push(preamble.replace(/\n+$/,''));
    for(const part of kept)if(part.trim())pieces.push(part.replace(/\n+$/,''));
    const next=`${pieces.join('\n\n')}\n`.replaceAll('\n',eol);
    await save(Buffer.from(next,'utf8'));
    return 'updated';
  }
  const ending=bytes.at(-1)===10?'':eol;
  await save(Buffer.concat([bytes,Buffer.from(`${ending}${eol}${tinkaGuideBlock(boards,eol)}${eol}`,'utf8')]));
  return 'added';
}

export function isManagedSetupScript(bytes){
  if(bytes===null)return true;
  const text=bytes.toString('utf8');
  return text.includes('// tinka:managed-setup')||(text.includes("DEFAULT_REPO = 'bladnman/tinka'")&&text.includes('readSafeZip')&&text.includes('installArchive'));
}

export async function refreshSetupScript(directory,{write=true}={}){
  const setupPath=path.join(directory,'setup.mjs');
  const details=await statOptional(setupPath);
  if(details&&(details.isSymbolicLink()||!details.isFile()))throw new Error('tinka/setup.mjs must be a regular file.');
  const existing=details?await readFile(setupPath):null;
  if(!isManagedSetupScript(existing))return {outcome:'custom',notice:'Preserved custom tinka/setup.mjs.'};
  const target=await readFile(path.join(appRoot,'scripts/install.mjs'));
  const executable=Boolean(details&&details.mode&0o111);
  if(existing&&existing.equals(target)&&executable)return {outcome:'current',notice:''};
  if(write)await atomicWrite(setupPath,target,{mode:0o755});
  return {outcome:existing?'updated':'added',notice:''};
}

const IGNORE_RULES=['/app/','/local/','/.app.backup-*/','/.app.stage-*/','/.app.operation-lock/','/.app.operation-lock.recovery/'];
async function refreshGitignore(directory,{write=true}={}){
  const ignoreFile=path.join(directory,'.gitignore');
  const ignores=await readOptional(ignoreFile)||'';
  const missing=IGNORE_RULES.filter(rule=>!ignores.split(/\r?\n/).includes(rule));
  if(missing.length&&write)await appendFile(ignoreFile,`${ignores&&!ignores.endsWith('\n')?'\n':''}${missing.join('\n')}\n`);
}

const NOTICES={
  added:'Added the Tinka section to AGENTS.md.',
  'added-beside-own':'Added the Tinka section to AGENTS.md. Its older Tinka section outside the markers can be removed.',
  updated:'Updated the Tinka section in AGENTS.md.',
  unmatched:'AGENTS.md has an unmatched Tinka marker; left unchanged. Fix or remove it so Tinka can manage its section.'
};
const GUIDE_NOTICES={
  unmatched:'TINKA.md has an unmatched Tinka marker; left unchanged. Fix or remove it so Tinka can manage its section.'
};

// Old app history agents once wrote into TINKA.md: a 64-character SHA-256 or a
// release package name such as tinka-v1.2.0.zip. A pointer to tinka/HISTORY.md
// or a bare tinka/packages/ mention does not count.
const HISTORY_EVIDENCE=/(?<![0-9A-Fa-f])[0-9A-Fa-f]{64}(?![0-9A-Fa-f])|tinka-v\d+\.\d+\.\d+[\w.-]*\.zip/;
export const TINKA_HISTORY_NOTICE='TINKA.md has old app history (checksums or package names) outside the Tinka markers; Tinka leaves it unchanged. To move it out, follow "Moving old history out of TINKA.md" in tinka/app/docs/AGENT.md.';
// Read-only: names such history outside a complete marker pair, else ''.
export async function tinkaHistoryNotice(root){
  const bytes=await readOptionalBytes(path.join(root,'TINKA.md')).catch(()=>null);
  if(!bytes?.length)return '';
  const text=bytes.toString('utf8');
  const start=START_LINE.exec(text);
  const end=start&&END_LINE.exec(text.slice(start.index));
  if(!end)return '';
  const outside=`${text.slice(0,start.index)}\n${text.slice(start.index+end.index+end[0].length)}`;
  return HISTORY_EVIDENCE.test(outside)?TINKA_HISTORY_NOTICE:'';
}

// Claude Code skips AGENTS.md when the project has a CLAUDE.md that does not
// import it. Read-only: Tinka never edits those files. '' when all is well.
const CLAUDE_FILES=['CLAUDE.md','.claude/CLAUDE.md','CLAUDE.local.md'];
export async function claudeNotice(root){
  root=await realpath(root);
  const agents=await realpath(path.join(root,'AGENTS.md')).catch(()=>null);
  if(!agents)return '';
  const seen=new Set();
  const reaches=async(file,depth=0)=>{
    const real=await realpath(file).catch(()=>null);
    if(real===agents)return true;
    if(!real||depth>4||seen.has(real)||!isInside(root,real))return false;
    seen.add(real);
    const text=(await readFile(real,'utf8').catch(()=>'')).replace(/^(```|~~~)[\s\S]*?^\1/gm,'').replace(/`[^`\n]*`/g,'');
    for(const [,name] of text.matchAll(/(?:^|\s)@([^\s@]+)/g))if(await reaches(path.resolve(path.dirname(real),name),depth+1))return true;
    return false;
  };
  const present=[];
  for(const name of CLAUDE_FILES)if(await statOptional(path.join(root,name)).catch(()=>null))present.push(name);
  for(const name of present)if(await reaches(path.join(root,name)))return '';
  if(!present.length)return '';
  const [name]=present;
  return `Claude Code can't see this project's Tinka instructions, because ${name} doesn't include AGENTS.md. To fix it, add this line to ${name}: \`${name.startsWith('.claude/')?'@../AGENTS.md':'@AGENTS.md'}\``;
}

// Refreshes the project-root AGENTS.md block. Returns its outcome and notice.
export async function refreshProjectInstructions(root,{write=true}={}){
  const outcome=await applyTinkaSection(path.join(root,'AGENTS.md'),{write});
  return {outcome,notice:NOTICES[outcome]||''};
}

// Atomically strips any legacy version pin from tinka/project.json and refreshes
// tinka/setup.mjs, tinka/.gitignore, TINKA.md markers, and AGENTS.md markers.
export async function refreshProjectArtifacts(projectRoot,{write=true}={}){
  const root=await realpath(path.resolve(projectRoot));
  const directory=path.join(root,'tinka');
  const dirStat=await statOptional(directory);
  if(!dirStat||dirStat.isSymbolicLink()||!dirStat.isDirectory()||await realpath(directory)!==directory)return {outcome:'none',notice:''};
  const manifestPath=path.join(directory,'project.json');
  const previousText=await readOptional(manifestPath);
  if(previousText===null)return {outcome:'none',notice:''};
  const previous=JSON.parse(previousText);
  if(!previous||typeof previous!=='object'||Array.isArray(previous)||(previous.schemaVersion!==undefined&&previous.schemaVersion!==1)||typeof previous.boards!=='string'||!previous.boards.trim()||path.isAbsolute(previous.boards))throw new Error('Invalid tinka/project.json.');
  if(previous.projectLabel!==undefined&&(typeof previous.projectLabel!=='string'||!previous.projectLabel.trim()))throw new Error('Invalid tinka/project.json.');
  if(previous.name!==undefined&&(typeof previous.name!=='string'||!previous.name.trim()))throw new Error('Invalid tinka/project.json.');
  const repo=previous.repo||'bladnman/tinka';
  if(typeof repo!=='string'||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)||repo.split('/').some(part=>part==='.'||part==='..'))throw new Error('Project repository must be OWNER/REPO.');
  const labelField=previous.projectLabel!==undefined?{projectLabel:previous.projectLabel.trim()}:previous.name!==undefined?{name:previous.name.trim()}:{};
  const manifest={schemaVersion:1,...labelField,boards:previous.boards,repo};
  const manifestText=`${JSON.stringify(manifest,null,2)}\n`;
  if(write&&previousText!==manifestText)await atomicWrite(manifestPath,manifestText);
  await refreshSetupScript(directory,{write});
  await refreshGitignore(directory,{write});
  let guideNotice='';
  try{
    const guideOutcome=await applyTinkaGuide(path.join(root,'TINKA.md'),manifest.boards,{write});
    guideNotice=GUIDE_NOTICES[guideOutcome]||'';
  }catch(error){guideNotice=`Warning: Tinka could not refresh TINKA.md: ${error.message}`;}
  const agents=await refreshProjectInstructions(root,{write});
  const notices=[agents.notice,guideNotice].filter(Boolean);
  return {outcome:agents.outcome,notice:notices.join('\n')};
}

export async function projectInstructions(options){
  if(!options.project)throw new Error('Provide --project /absolute/project.');
  const root=await realpath(path.resolve(options.project));
  if(await readOptional(path.join(root,'tinka/project.json'))===null)throw new Error('No tinka/project.json in this project; use project init.');
  return (await refreshProjectInstructions(root)).notice||'Tinka project instructions are current.';
}

export async function addBoardGuide(directory){
  return createOnly(path.join(directory,'AGENTS.md'),await readFile(path.join(appRoot,'docs/BOARD.md'),'utf8'));
}

// Durable project metadata uses relative paths and never stores a version pin.
// Machine-specific config and the replaceable app are prepared by tinka/setup.mjs.
export async function initializeProject(options,initializeConfig){
  if(!options.project)throw new Error('Provide --project /absolute/project.');
  const root=await realpath(path.resolve(options.project));
  const directory=path.join(root,'tinka');
  if(isInside(appRoot,directory))throw new Error('Project data must live outside the application folder.');
  await mkdir(directory,{recursive:true});
  if(await realpath(directory)!==directory)throw new Error('The project tinka folder must not be a symlink.');
  const manifestPath=path.join(directory,'project.json');
  const previousText=await readOptional(manifestPath);
  const previous=previousText===null?null:JSON.parse(previousText);
  if(previous&&(typeof previous!=='object'||Array.isArray(previous)||(previous.schemaVersion!==undefined&&previous.schemaVersion!==1)||typeof previous.boards!=='string'||!previous.boards.trim()||(previous.projectLabel!==undefined&&(typeof previous.projectLabel!=='string'||!previous.projectLabel.trim()))||(previous.name!==undefined&&(typeof previous.name!=='string'||!previous.name.trim()))))throw new Error('Invalid tinka/project.json.');
  const boards=options.boards||previous?.boards||'design/boards';
  const expectedBoards=await resolveProjectBoards(root,directory,boards);
  const previousLabel=previous?.projectLabel?.trim()||previous?.name?.trim();
  const label=(options.label||previousLabel||path.basename(root)).trim();
  if(!label)throw new Error('Project label must be nonempty.');
  if(previous&&(previous.boards!==boards||(options.label&&previousLabel&&previousLabel!==label)))throw new Error('Existing project settings differ; edit tinka/project.json deliberately before changing them.');
  const repo=options.repo||previous?.repo||'bladnman/tinka';
  if(typeof repo!=='string'||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)||repo.split('/').some(part=>part==='.'||part==='..'))throw new Error('Project repository must be OWNER/REPO.');
  await mkdir(expectedBoards,{recursive:true});
  const canonicalBoards=await realpath(expectedBoards);
  if(canonicalBoards===root||!isInside(root,canonicalBoards)||isInside(directory,canonicalBoards)||isInside(canonicalBoards,directory))throw new Error('Project boards must remain inside this checkout, outside tinka/.');
  const local=path.join(directory,'local');
  await mkdir(local,{recursive:true});
  if(await realpath(local)!==local)throw new Error('The local config folder must not be a symlink.');
  const configPath=path.join(local,'config.json');
  const existingConfig=await readOptional(configPath);
  if(existingConfig){
    const config=JSON.parse(existingConfig);
    const configuredBoards=typeof config?.boardsRoot==='string'&&path.isAbsolute(config.boardsRoot)?await canonicalFuturePath(config.boardsRoot):null;
    if(configuredBoards!==canonicalBoards)throw new Error('Local config belongs to another location or project. Keep tinka/local untracked; inspect it before restoring this checkout.');
    // Validate an optional custom metadata root but retain the user's config
    // byte-for-byte. Portable setup restores the default under boardsRoot;
    // arbitrary custom absolute roots need their own deliberate restoration.
    const loaded=await loadConfig(configPath);
    const replaceable=path.join(directory,'app');
    if(isInside(replaceable,loaded.workspaceRoot)||isInside(loaded.workspaceRoot,replaceable))throw new Error('Workspace metadata must remain outside the replaceable app directory.');
  }else await initializeConfig({config:configPath,boards:canonicalBoards,label});
  const labelField=options.label||!previous?{projectLabel:label}:previous.projectLabel!==undefined?{projectLabel:previous.projectLabel.trim()}:previous.name!==undefined?{name:previous.name.trim()}:{};
  const manifest={schemaVersion:1,...labelField,boards,repo};
  const manifestText=`${JSON.stringify(manifest,null,2)}\n`;
  if(previousText!==manifestText)await atomicWrite(manifestPath,manifestText);
  await refreshSetupScript(directory);
  await refreshGitignore(directory);
  const guideOutcome=await applyTinkaGuide(path.join(root,'TINKA.md'),boards);
  const {notice}=await refreshProjectInstructions(root);
  const extraNotices=[notice,GUIDE_NOTICES[guideOutcome]||'',await tinkaHistoryNotice(root),await claudeNotice(root).catch(()=>'')].filter(Boolean);
  return [`Tinka project prepared. Commit TINKA.md, AGENTS.md, tinka/project.json, tinka/setup.mjs, tinka/.gitignore and ${boards}/ (including disk notes).`,...extraNotices,`Setup / update: node ${path.join(directory,'setup.mjs')}`,`Start: node ${path.join(directory,'app/cli.mjs')} start --config ${configPath}`].join('\n');
}
