// Whether the running code answers a request that came over the web (server.mjs) or a command
// on this computer (lib/cli.mjs, tools and tests that use the library directly). Everything a
// request starts sees it, so a rule for web requests needs one check, where the change is made.
import {AsyncLocalStorage} from 'node:async_hooks';
const web=new AsyncLocalStorage();
export const answersWeb=handler=>(...args)=>web.run(true,()=>handler(...args));
export const overWeb=()=>web.getStore()===true;
