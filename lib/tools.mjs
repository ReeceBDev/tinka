import {guardedToolDefinition} from './guarded-write.mjs';
import {readFile,open} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {readWorkspace,workspaceHeader,workspaceView,getBoardSnapshot,getItemSnapshot,getBoardGeometry,boardExists,applyOperation,applyFileImport} from './workspace.mjs';
import {searchWorkspace,rebuildDiscovery,inspectWorkspace} from './discovery.mjs';
import {listWorkspace} from './recent.mjs';
import {feedbackToolDefinitions,dispatchFeedbackTool} from './feedback.mjs';
import {highlightToolDefinitions,dispatchHighlightTool} from './highlights.mjs';
import {reanchorToolDefinitions,dispatchReanchorTool} from './reanchor.mjs';
import {inboxToolDefinitions,feedbackInbox} from './inbox.mjs';
import {migrateLegacy} from './migrate.mjs';
import {createLinkPreview} from './link-preview.mjs';
import {storeError} from './store.mjs';
import {boardDirectory} from './paths.mjs';
import {withLinks,withReadLinks} from './links.mjs';
const catalog=JSON.parse(await readFile(new URL('./tools.json',import.meta.url),'utf8'));
// The checked-in file includes these definitions for immediate offline reading;
// the owning module remains the runtime definition source and is parity-tested.
const ownedDefinitions=[guardedToolDefinition,...feedbackToolDefinitions,...highlightToolDefinitions,...reanchorToolDefinitions,...inboxToolDefinitions];
const definitions=[...catalog.tools.filter(t=>!ownedDefinitions.some(f=>f.name===t.name)),...ownedDefinitions];
export function listTools(){return {...catalog,tools:structuredClone(definitions)};}
export function toolDefinition(name){return definitions.find(tool=>tool.name===name);}
// The same input check a call makes, without running it (docs/QUICKREF.md examples are tested with it).
export function validateToolInput(name,input){const tool=toolDefinition(name);if(!tool)throw storeError(404,'Unknown Tinka tool.');validate(input,tool.inputSchema);}
function validate(value,schema,label='arguments'){
  if(schema.oneOf){if(schema.oneOf.filter(part=>{try{validate(value,part,label);return true;}catch{return false;}}).length!==1)throw storeError(400,`${label} must match one supported shape.`);return;}
  if(schema.enum&&!schema.enum.some(option=>Object.is(option,value)))throw storeError(400,`Invalid ${label}.`);
  if(Object.hasOwn(schema,'const')&&!Object.is(schema.const,value))throw storeError(400,`Invalid ${label}.`);
  if(schema.type){const valid=schema.type==='null'?value===null:schema.type==='object'?value!==null&&typeof value==='object'&&!Array.isArray(value):schema.type==='array'?Array.isArray(value):schema.type==='integer'?Number.isSafeInteger(value):schema.type==='number'?typeof value==='number'&&Number.isFinite(value):typeof value===schema.type;if(!valid)throw storeError(400,`${label} must be ${schema.type}.`);}
  if(typeof value==='number'&&(schema.minimum!==undefined&&value<schema.minimum||schema.maximum!==undefined&&value>schema.maximum||schema.exclusiveMinimum!==undefined&&value<=schema.exclusiveMinimum))throw storeError(400,`${label} is out of range.`);
  if(typeof value==='string'&&(schema.minLength!==undefined&&value.length<schema.minLength||schema.maxLength!==undefined&&value.length>schema.maxLength||schema.pattern&&!new RegExp(schema.pattern).test(value)))throw storeError(400,`Invalid ${label}.`);
  if(Array.isArray(value)){if(schema.minItems!==undefined&&value.length<schema.minItems||schema.maxItems!==undefined&&value.length>schema.maxItems)throw storeError(400,`Invalid ${label} length.`);if(schema.items)value.forEach((entry,index)=>validate(entry,schema.items,`${label}[${index}]`));}
  if(value&&typeof value==='object'&&!Array.isArray(value)){
    for(const key of schema.required||[])if(!Object.hasOwn(value,key))throw storeError(400,`${label}.${key} is required.`);
    if(schema.additionalProperties===false&&Object.keys(value).some(key=>!Object.hasOwn(schema.properties||{},key)))throw storeError(400,`Unknown ${label} field.`);
    for(const [key,entry] of Object.entries(value))if(schema.properties?.[key])validate(entry,schema.properties[key],`${label}.${key}`);
  }
}
// A board created by CLI `board create` before the workspace exists is a legacy
// folder the workspace tools cannot address. Name it and the two ways forward
// instead of a bare "Board not found".
async function legacyBoardHint(config,input,error){
  if(error?.status!==404||error.message!=='Board not found.')return error;
  const fields=[input,input?.operation].filter(value=>value&&typeof value==='object');
  for(const id of new Set(fields.flatMap(value=>[value.boardId,value.targetBoardId,value.parentBoardId]).filter(id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)))){
    const legacy=await boardDirectory(config.boardsRoot,id).then(directory=>readFile(path.join(directory,'board.json'),'utf8')).then(text=>JSON.parse(text)?.schemaVersion===1,()=>false);
    if(!legacy||await boardExists(config,id).catch(()=>false))continue;
    return storeError(404,`Board "${id}" is a legacy board folder, which workspace tools cannot use. Bring it into the workspace, keeping its ID: workspace migrate --config ${config.configPath} --dry-run, then --apply. Or make a workspace board instead: tools call board.create --config ${config.configPath} --json '{"id":"NEW_ID","title":"TITLE"}'.`);
  }
  return error;
}
export async function callTool(config,name,input={},options={}){
  let response;
  try{response=await dispatchTool(config,name,input,options);}
  catch(error){throw await legacyBoardHint(config,input,error);}
  // A changing call also returns `link` (and `links` for several Tinkas): the
  // direct Tinka link to what it added or changed, for the agent to hand on.
  const tool=toolDefinition(name);
  if(!tool?.mutating)return withReadLinks(config,name,response);
  if(name==='workspace.guarded')return withLinks(config,input.operation?.type,input.operation,response);
  if(name==='workspace.apply'){const op=input.operation?.type==='guarded'?input.operation.operation:input.operation;return withLinks(config,op?.type,op,response);}
  return withLinks(config,tool.operation||name,input,response);
}
function pickDefined(source,keys){
  const out={};
  for(const key of keys)if(source[key]!==undefined)out[key]=source[key];
  return out;
}
function createDecorationOp(input,decoration,extra={}){
  return {type:'createDecoration',boardId:input.boardId,...pickDefined(input,['expectedRevision','operationId','containerId']),...extra,decoration};
}
const DECORATION_PRIMITIVES={
  'text.create':input=>createDecorationOp(input,{
    type:'text',
    ...pickDefined(input,['id','text','x','y','width','height','color','textSize','textAlign','textFace','textFill','textBorder','textPadding','z']),
    textSizing:input.textSizing??'auto',
  }),
  'sticky.create':input=>createDecorationOp(input,{
    type:'region',
    shape:'rectangle',
    color:input.color??'palette:gold',
    ...pickDefined(input,['id','text','x','y','width','height','textSize','textAlign','z']),
  }),
  'arrow.create':input=>createDecorationOp(input,{
    type:'line',
    color:input.color??'palette:sage',
    route:input.route??'curved',
    endArrow:input.endArrow??true,
    startArrow:input.startArrow??false,
    ...pickDefined(input,['id','from','to','text','dashed','thickness','bend','z']),
  }),
  'sticker.create':input=>{
    const rawEmoji=input.emoji!==undefined?input.emoji:input.text;
    if(rawEmoji===undefined)throw storeError(400,'arguments.emoji is required.');
    const emojiText=typeof rawEmoji==='string'?rawEmoji.trim():rawEmoji;
    return createDecorationOp(input,{
      type:'text',
      sticker:true,
      text:emojiText,
      color:input.color??'palette:neutral',
      ...pickDefined(input,['id','x','y','rotation','z']),
      ...(input.size!==undefined?{width:input.size,height:input.size}:{}),
    });
  },
  'shape.create':input=>createDecorationOp(input,{
    type:'region',
    shape:input.shape??'rounded',
    color:input.color??'palette:sage',
    ...pickDefined(input,['id','text','x','y','width','height','textSize','textAlign','z']),
  }),
  'region.create':input=>createDecorationOp(input,{
    type:'region',
    color:input.color??'palette:sage',
    ...pickDefined(input,['id','text','x','y','width','height','textSize','textAlign','z']),
  }),
  'container.create':input=>createDecorationOp(input,{
    type:'region',
    color:input.color??'#dbe5d3',
    ...pickDefined(input,['id','text','x','y','width','height','z']),
    container:{
      layout:input.layout??'vertical',
      children:input.children??[],
      ...pickDefined(input,['padding','gap','columns']),
    },
  },input.initialText===true?{initialText:true}:{}),
};
async function dispatchTool(config,name,input={}, {transport='cli'}={}){
  const tool=toolDefinition(name);if(!tool)throw storeError(404,'Unknown Tinka tool.');
  if(tool.transports&&!tool.transports.includes(transport))throw storeError(400,'This tool is available through the CLI only.');
  validate(input,tool.inputSchema);
  if(feedbackToolDefinitions.some(t=>t.name===name))return dispatchFeedbackTool(config,name,input);
  if(highlightToolDefinitions.some(t=>t.name===name))return dispatchHighlightTool(config,name,input);
  if(reanchorToolDefinitions.some(t=>t.name===name))return dispatchReanchorTool(config,name,input);
  if(name==='feedback.inbox')return feedbackInbox(config,input);
  if(Object.hasOwn(DECORATION_PRIMITIVES,name))return applyOperation(config,DECORATION_PRIMITIVES[name](input));
  if(tool.operation)return applyOperation(config,{type:tool.operation,...input});
  switch(name){
    case 'workspace.search':return (input.view==='list'?listWorkspace:searchWorkspace)(config,input);
    case 'workspace.recent':return searchWorkspace(config,{...input,sort:'updatedAt',direction:'desc'});
    case 'workspace.show':return readWorkspace(config);
    case 'workspace.view':return input.view==='header'?workspaceHeader(config):workspaceView(config,input.view,{covers:input.covers!==false,changes:true});
    case 'workspace.rebuildIndex':return rebuildDiscovery(config);
    case 'workspace.inspect':return inspectWorkspace(config);
    case 'workspace.migrate':return migrateLegacy(config,input);
    case 'workspace.guarded':return applyOperation(config,{type:'guarded',...input});
    case 'workspace.apply':return applyOperation(config,input.operation);
    case 'item.get':{const item=await getItemSnapshot(config,input.itemId);if(!item)throw storeError(404,'Item not found.');return item;}
    case 'board.get':{const board=await getBoardSnapshot(config,input.boardId);if(!board)throw storeError(404,'Board not found.');return board;}
    case 'board.geometry':return getBoardGeometry(config,input.boardId);
    case 'link.preview':return createLinkPreview(input.url);
    case 'files.import':{
      const {paths,...metadata}=input;const files=[];
      let total=0;
      for(const file of paths){
        const handle=await open(path.resolve(file),constants.O_RDONLY|constants.O_NONBLOCK);
        try{
          const details=await handle.stat();
          if(!details.isFile()||!details.size)throw storeError(400,'Import paths must name nonempty regular files.');
          total+=details.size;
          if(details.size>20*1024*1024||total>50*1024*1024)throw storeError(413,'Files may be up to 20 MiB each and 50 MiB per batch.');
          // Bound even a concurrently growing file; never read devices or pipes.
          const bytes=Buffer.alloc(details.size+1);let length=0;
          while(length<bytes.length){const result=await handle.read(bytes,length,bytes.length-length,null);if(!result.bytesRead)break;length+=result.bytesRead;}
          if(length!==details.size)throw storeError(409,'Import source changed while reading. Retry from a stable file.');
          files.push({name:path.basename(file),bytes:bytes.subarray(0,length)});
        }finally{await handle.close();}
      }
      return applyFileImport(config,metadata,files);
    }
    default:throw storeError(404,'Tool dispatch is unavailable.');
  }
}
