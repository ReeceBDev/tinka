import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {linkFinder,markdownLink} from './links.mjs';

// `link TARGET…`: the Tinka link of anything on a board, from its file, title, ID
// or an older link. Reads the saved index only and changes nothing.
const NONE='Not on a board. Add it with item.create, or tell the user it has no link.';
const real=file=>realpath(file).catch(()=>null);
const unversioned=file=>file.replace(/-v\d+(?=\.[^.]+$)/i,'');

export async function findLinks(config,targets,{running}){
  const instance=await running(config);
  if(!instance)throw new Error(`This project's Tinka is not running. Run the start command from TINKA.md, then retry.`);
  const open=await linkFinder(config,instance.url);
  if(!open)throw new Error('This Tinka has no workspace yet, so nothing has a link.');
  const {metadata,index}=open.catalog,items=Object.values(index.items),files=[];
  const roots={};
  for(const [id,root] of Object.entries(metadata.resourceRoots||{}))roots[id]=await real(path.resolve(config.workspaceRoot,root.path));
  for(const item of items)for(const ref of item.files||[])if(roots[ref.rootId])files.push({item,file:path.join(roots[ref.rootId],ref.path)});
  const inFiles=test=>files.filter(row=>test(row.file)).map(row=>row.item);

  async function find(target){
    // A link starts at its address; a file may well lie in a folder named boards.
    const link=/^(?:https?:\/\/[^/]+)?\/boards\/([^/#?]+)\/?(?:#items\/([^?~]+))?/.exec(target);
    let id=target;
    if(link)try{id=decodeURIComponent(link[2]||link[1]);}catch{}
    const placed=Object.values(index.boards).flatMap(board=>board.placements).find(p=>p.id===id);
    if(placed)return {found:[index.items[placed.itemId]]};
    if(Object.hasOwn(index.boards,id))return {found:[index.items[index.boards[id].ownerItemId]]};
    if(Object.hasOwn(index.items,id))return {found:[index.items[id]]};
    const file=await real(path.resolve(target));
    if(file){
      const found=inFiles(other=>other===file||unversioned(other)===unversioned(file));
      if(found.length)return {found};
      // Not on a board itself: a page beside it, or one folder up, may be what it shows.
      for(const folder of [path.dirname(file),path.dirname(path.dirname(file))]){
        const near=inFiles(other=>path.dirname(other)===folder);
        if(near.length)return {guess:true,found:near};
      }
      return {found:[]};
    }
    const text=target.toLocaleLowerCase('en-US'),title=item=>item.title.toLocaleLowerCase('en-US');
    for(const found of [items.filter(item=>title(item)===text),items.filter(item=>title(item).includes(text)),inFiles(other=>path.basename(other).toLocaleLowerCase('en-US')===path.basename(text))])
      if(found.some(item=>open.item(item.id).length))return {found};
    return {found:[]};
  }

  const lines=[];let any=false;
  for(const target of targets){
    const {guess,found}=await find(target);
    const rows=[...new Set(found)].map(item=>[item,open.item(item.id)]).filter(([,urls])=>urls.length);
    if(targets.length>1)lines.push(`${target}:`);
    if(!rows.length){lines.push(NONE);continue;}
    if(guess)lines.push('Not on a board itself. If it was made from one of these, give that link:');else any=true;
    for(const [item,urls] of rows.slice(0,5))lines.push(`${markdownLink(item.title,urls[0])}${urls.length>1?` (also in ${urls.length-1} other ${urls.length===2?'place':'places'})`:''}`);
    if(rows.length>5)lines.push(`and ${rows.length-5} more; name it more exactly.`);
  }
  if(!any)throw new Error(lines.join('\n'));
  return lines.join('\n');
}
