import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {toolDefinition,validateToolInput} from '../lib/tools.mjs';
import {tinkaGuideSection} from '../lib/project.mjs';

// docs/QUICKREF.md is the one page agents read for everyday board work, so its
// examples must stay true to the shipped tools, CLI and docs.
const read=name=>readFile(new URL(`../${name}`,import.meta.url),'utf8');
const quickref=await read('docs/QUICKREF.md');
const AGENT_ACTOR=JSON.stringify({id:'agent',label:'Agent',kind:'agent'});

// Every `tool.name {…}` in the page, with its balanced braces (strings respected).
function examples(text){
  const found=[],pattern=/\b([a-z]+\.[a-zA-Z]+)\s+\{/g;
  let match;
  while((match=pattern.exec(text))){
    if(!toolDefinition(match[1]))continue;
    const start=match.index+match[0].length-1;
    let depth=0,inString=false,end=-1;
    for(let index=start;index<text.length&&end<0;index++){
      const char=text[index];
      if(inString){if(char==='\\')index++;else if(char==='"')inString=false;continue;}
      if(char==='"')inString=true;
      else if(char==='{'||char==='[')depth++;
      else if((char==='}'||char===']')&&--depth===0)end=index;
    }
    assert(end>start,`Unbalanced example for ${match[1]}`);
    found.push({name:match[1],source:text.slice(start,end+1)});
  }
  return found;
}
// Top-level keys of a JSON object or a key-list shorthand such as {"boardId","x","y"}.
function topKeys(source){
  const keys=[];let depth=0,previous='';
  for(let index=0;index<source.length;index++){
    const char=source[index];
    if(char==='"'){
      let close=index+1;
      while(source[close]!=='"'){if(source[close]==='\\')close++;close++;}
      if(depth===1&&(previous==='{'||previous===','))keys.push(source.slice(index+1,close));
      index=close;previous='"';continue;
    }
    if(/\s/.test(char))continue;
    if(char==='{'||char==='[')depth++;else if(char==='}'||char===']')depth--;
    previous=char;
  }
  return keys;
}

test('every QUICKREF tool example matches its tool schema',()=>{
  const found=examples(quickref);
  let complete=0;
  for(const {name,source} of found){
    let input;
    try{input=JSON.parse(source.replaceAll(':A',`:${AGENT_ACTOR}`).replaceAll(':N',':1'));}catch{input=undefined;}
    if(input!==undefined){
      assert.doesNotThrow(()=>validateToolInput(name,input),`${name} ${source}`);
      complete++;
      continue;
    }
    // A key-list shorthand names real fields and every required one.
    const schema=toolDefinition(name).inputSchema,keys=topKeys(source);
    for(const key of keys)assert(Object.hasOwn(schema.properties||{},key),`${name} has no field ${key}`);
    for(const key of schema.required||[])assert(keys.includes(key),`${name} example lacks required ${key}`);
  }
  assert(found.length>=20,`only ${found.length} examples found`);
  assert(complete>=15,`only ${complete} complete examples found`);
});

test('QUICKREF commands, cited headings and size stay current',async()=>{
  const cli=await read('lib/cli.mjs'),agent=await read('docs/AGENT.md'),protocol=await read('docs/PROTOCOL.md');
  const commands=[...quickref.matchAll(/node tinka\/app\/cli\.mjs ([a-z]+)(?: ([a-z]+))?/g)];
  assert(commands.length>=7);
  for(const [,first,second] of commands){
    assert.match(cli,new RegExp(`node cli\\.mjs [a-z|]*\\b${first}\\b`),`unknown command ${first}`);
    if(['tools','item','board'].includes(first))assert(cli.includes(`node cli.mjs ${first} ${second}`),`unknown command ${first} ${second}`);
  }
  const headings=new Set(`${agent}\n${protocol}`.split('\n').filter(line=>/^#{1,4} /.test(line)).map(line=>line.replace(/^#+ /,'')));
  const cited=[...quickref.slice(quickref.indexOf('## Read the full docs first for')).matchAll(/"([^"]+)"/g)].map(match=>match[1].replace(/\s+/g,' '));
  assert(cited.length>=10);
  for(const heading of cited)assert(headings.has(heading),`QUICKREF cites missing heading "${heading}"`);
  assert(Buffer.byteLength(quickref)<=14*1024,`QUICKREF.md is ${Buffer.byteLength(quickref)} bytes`);
  assert.doesNotMatch(quickref,/\d+\.\d+\.\d+/);
});

test('the generated TINKA.md section sends agents to QUICKREF first',()=>{
  const section=tinkaGuideSection('design/boards');
  assert.match(section,/read the installed app's\n\[quick reference\]\(tinka\/app\/docs\/QUICKREF\.md\)/);
  assert.match(section,/Open the\n\[agent guide\]\(tinka\/app\/docs\/AGENT\.md\) or \[protocol\]\(tinka\/app\/docs\/PROTOCOL\.md\)\nonly for the tasks its last section names/);
  assert.match(section,/relative to `design\/boards\/\.tinka`/);
  assert.match(section,/The quick reference has the exact calls\./);
  assert.doesNotMatch(section,/Before editing boards, read their/);
});
