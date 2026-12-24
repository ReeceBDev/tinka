import {setPageVersion, waitForWritesIdle} from './update-hold.js';
import {ProjectNavigator} from './navigator.js';
import {mountAppearance} from './appearance.js';
mountAppearance(document.getElementById('home-appearance'));
import {watchChanges} from './live.js';
import { openRemovalPrompt, openCoverPrompt } from './agent-prompt.js';
import { WorkspaceHome, homeView, sortHomeBoards, boardInfo, SORT_LABELS, FALLBACK_ART, NEW_BOARD_CARD } from './workspace-home.js';
import { startLiveDates, installDateTooltip } from './relative-dates.js';
import { bindBackdropDismiss } from './workspace.js';
const $=id=>document.getElementById(id);
let graphHome=null;
let finishHomeSetup;
const homeReady=new Promise(resolve=>{finishHomeSetup=resolve;});
let config={},lastRevision=null,lastBoards=[],shellRevision=null,reloadPending=false;
const newBoardPrompt=$('new-dialog');
bindBackdropDismiss(newBoardPrompt);
newBoardPrompt.querySelector('.workspace-close').onclick=()=>newBoardPrompt.close();
const fallbackArtwork=FALLBACK_ART;
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function fileURL(id,value){const pieces=String(value||'').split('/');if(!value||pieces.some(p=>p==='..'||p.startsWith('.'))||String(value).startsWith('/')||String(value).includes('://'))return null;return `/boards/${encodeURIComponent(id)}/files/${pieces.map(encodeURIComponent).join('/')}`;}
function renderBoards(boards){
 lastBoards=boards;
 const shown=sortHomeBoards(boards);
 $('board-count').textContent=shown.length||'';
 $('board-grid').innerHTML=shown.map(b=>{const cover=fileURL(b.id,b.cover);return `<article class="board-card" data-home-board="${escape(b.id)}"><a class="board-link" href="/boards/${encodeURIComponent(b.id)}/"><div class="board-art" aria-hidden="true">${cover?`<img src="${escape(cover)}" alt="" loading="lazy">`:fallbackArtwork}</div>${boardInfo(b)}</a><div class="board-actions"><button type="button" class="tk-btn tk-sm" data-cover-board="${escape(b.id)}" aria-label="Change cover for ${escape(b.title)}">Change cover…</button><button class="remove-action remove-board tk-btn tk-sm" type="button" data-remove-board="${escape(b.id)}" aria-label="Remove ${escape(b.title)} board" title="Get a removal prompt">Remove…</button></div></article>`;}).join('')||NEW_BOARD_CARD;
 startLiveDates(document);
}
function rerender(){if(graphHome?.active)graphHome.render();else if(lastRevision!==null)renderBoards(lastBoards);}
async function refresh(){try{const response=await fetch('/api/boards',{cache:'no-store'});if(!response.ok)throw new Error('The board folder is unavailable.');const data=await response.json();if(shellRevision&&data.shellRevision&&shellRevision!==data.shellRevision)reloadPending=true;shellRevision=data.shellRevision||shellRevision;if(reloadPending&&!document.querySelector('dialog[open]')&&!document.body.classList.contains('tinka-updating')){location.reload();return;}const fingerprint=data.revision||JSON.stringify(data.boards);if(lastRevision!==fingerprint){renderBoards(data.boards||[]);lastRevision=fingerprint;}$('error').hidden=!data.errors?.length;if(data.errors?.length)$('error').textContent='Some boards could not be read. Your agent can check their board files.';$('connection').textContent='';document.querySelector('.live').classList.remove('offline');}catch(error){if(!document.body.classList.contains('tinka-updating')){$('connection').textContent='Reconnecting';document.querySelector('.live').classList.add('offline');if(lastRevision===null){$('error').textContent='Could not load your boards. Check that the local server is running.';$('error').hidden=false;}}}}
function updatePrompt(){
 const name=$('board-name').value.trim()||'Untitled exploration';const brief=$('board-brief').value.trim()||'Help me explore this idea. Propose a few distinct directions, then build working experiments I can compare.';
 $('agent-prompt').value=`Create a new Tinka board named “${name}” in my existing local workspace. No skill is required.\n\nProject: ${config.projectLabel}\nURL: ${config.url}\nApp: ${config.appPath||"(read project instructions or appPath in the config’s adjacent .pid.json)"}\nAgent instructions: ${config.agentGuidePath||"(read docs/AGENT.md if present, otherwise README, in that app)"}\nProtocol: ${config.protocolPath||"(read docs/PROTOCOL.md in that app)"}\nConfiguration: ${config.configPath||'(use this workspace’s external config)'}\nBoards folder: ${config.boardsRoot||'(use the configured boards folder)'}\n\n${brief}\n\nRead the supplied agent instructions and protocol paths, plus the project’s TINKA.md if present. Register the experiment slots first so I can see the work taking shape. Keep each experiment portable: no dependency on the board app, its own run instructions, and a handoff explaining what is real, simulated, and ready to carry into the target product. Create only the requested board and experiments. Do not add a reference board, workspace guide or starter experiment unless I explicitly request one. Make the important work visible on the board at a useful size. For a nested round, choose representative work and show it on the parent where useful, following the installed agent guide and protocol. Use honest previews and retain prior work. Preserve existing boards and notes.`;
 $('copy-status').textContent='';$('copy-prompt').textContent='Copy prompt';
}
function previewPrompt(open){
 $('new-board-prompt').hidden=!open;
 const button=$('show-board-prompt');
 button.textContent=open?'Hide prompt':'Preview prompt';button.setAttribute('aria-expanded',String(open));
}
document.addEventListener('click',async e=>{
 const newBoard=e.target.closest('.new-board');
 if(newBoard){
  await homeReady;
  if(document.querySelector('dialog[open]'))return;
  if(graphHome?.active)graphHome.create(newBoard);
  else{updatePrompt();previewPrompt(false);newBoardPrompt.showModal();$('board-name').focus();}
  return;
 }
 const cover=e.target.closest('[data-cover-board]');if(cover&&config.workspaceId){const board=lastBoards.find(item=>item.id===cover.dataset.coverBoard);if(board)openCoverPrompt(config,board);}
 const remove=e.target.closest('[data-remove-board]');if(remove&&config.workspaceId){const board=lastBoards.find(item=>item.id===remove.dataset.removeBoard);if(board)openRemovalPrompt(config,board);}
});
$('board-name').addEventListener('input',updatePrompt);$('board-brief').addEventListener('input',updatePrompt);
$('show-board-prompt').onclick=()=>previewPrompt($('new-board-prompt').hidden);
newBoardPrompt.querySelector('form').onsubmit=async event=>{
 event.preventDefault();
 try{await navigator.clipboard.writeText($('agent-prompt').value);$('copy-status').textContent='Copied. Paste it into your agent conversation.';$('copy-prompt').textContent='Copied ✓';}
 catch{previewPrompt(true);$('agent-prompt').focus();$('agent-prompt').select();$('copy-status').textContent='Select and copy the prompt, then paste it into your agent conversation.';}
};
document.addEventListener('error',event=>{if(event.target.matches?.('.board-art img'))event.target.outerHTML=fallbackArtwork;},true);
let homeDirty=false,homeRunning=false;
async function drainHome(){if(!homeDirty||homeRunning||document.querySelector('dialog[open]'))return;homeRunning=true;try{while(homeDirty){homeDirty=false;await refresh();}}finally{homeRunning=false;}}
document.addEventListener('close',()=>drainHome(),true);
// The sort persists per workspace. Finding a board or a Tinka is the panel's job, here as on a board.
const sortGroup=$('sort-menu');
const sortKey=()=>config.workspaceId?`tinka/${config.workspaceId}/home-sort`:null;
function setSort(value,{save=true}={}){
 if(!Object.hasOwn(SORT_LABELS,value))value='updated';
 homeView.sort=value;
 $('sort-label').textContent=SORT_LABELS[value];
 for(const button of sortGroup.querySelectorAll('[data-sort]'))button.setAttribute('aria-pressed',String(button.dataset.sort===value));
 if(save&&sortKey())try{localStorage.setItem(sortKey(),value);}catch{}
}
sortGroup.addEventListener('click',e=>{const button=e.target.closest('[data-sort]');if(!button)return;sortGroup.hidePopover();if(graphHome?.canvas?.mode==='canvas')graphHome.canvas.setMode('grid');if(button.dataset.sort===homeView.sort)return;setSort(button.dataset.sort);rerender();});
// Both menus open under their button, on the side that has room.
for(const button of document.querySelectorAll('[popovertarget]'))$(button.getAttribute('popovertarget')).addEventListener('beforetoggle',event=>{
 if(event.newState!=='open')return;
 const box=button.getBoundingClientRect(),right=box.left>innerWidth/2;
 Object.assign(event.target.style,{top:`${box.bottom+6}px`,left:right?'auto':`${Math.max(8,box.left)}px`,right:right?`${Math.max(8,innerWidth-box.right)}px`:'auto'});
});
const openFind=()=>document.dispatchEvent(new CustomEvent('tinka:navigator-open'));
$('home-find').onclick=openFind;
const typing=el=>el?.closest?.('input,textarea,select,[contenteditable=""],[contenteditable="true"]');
document.addEventListener('keydown',e=>{if(e.key!=='/'||e.metaKey||e.ctrlKey||e.altKey||e.defaultPrevented||typing(e.target)||document.querySelector('dialog[open]'))return;e.preventDefault();openFind();});
try{const r=await fetch('/api/config');if(r.ok){config=await r.json();setPageVersion(config.version);$('workspace-name').textContent=config.projectLabel;document.title=`Tinka / ${config.projectLabel}`;
 const location=config.projectRoot||config.boardsRoot;
 if(location){$('project-location-label').textContent=config.projectRoot?'Project root':'Boards folder';$('project-location-path').textContent=location;$('project-location').hidden=false;}
 if(!config.projectRoot&&config.configPath){$('project-config-location').textContent=`Configuration: ${config.configPath}`;$('project-config-location').hidden=false;}
}}catch{}
try{setSort(sortKey()&&localStorage.getItem(sortKey())||'updated',{save:false});}catch{setSort('updated',{save:false});}
if(config.workspaceId)new ProjectNavigator(config).mount(document.querySelector('.masthead .brand'));
installDateTooltip();startLiveDates(document);
try{graphHome=new WorkspaceHome(config);if(!await graphHome.init())await refresh();}catch{await refresh();}finally{finishHomeSetup();}

window.__tinkaAutoReload=async()=>{
 await waitForWritesIdle(5000);
 const deadline=Date.now()+5000;
 while(Date.now()<deadline&&(graphHome?.client?.pendingWrites||graphHome?.canvas?.busy))await new Promise(resolve=>setTimeout(resolve,30));
 if(document.querySelector('dialog[open]')||graphHome?.canvas?.drag||graphHome?.marquee?.active)return false;
 location.reload();
 return true;
};
if(!graphHome?.active)watchChanges(config,{onChange:()=>{homeDirty=true;return drainHome();},onConnection:connected=>{if(!connected&&document.body.classList.contains('tinka-updating'))return;$('connection').textContent=connected?'':'Reconnecting';document.querySelector('.live').classList.toggle('offline',!connected);}});
