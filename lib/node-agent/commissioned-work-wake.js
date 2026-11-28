import path from "node:path";
import {pathToFileURL} from "node:url";
import {resolveCogentiaRoot} from "../paths.js";

/** Optional host-only adapter, analogous to the navigation gateway.
 * A missing binding leaves commissioned wakes pending in the calendar.
 */
export async function attachCommissionedWorkWake({env=process.env,node_id}={}){
 if(env.ONA_COMMISSIONED_WORK_WAKE!=="1")
   return {enabled:false,reason:"disabled",close:async()=>{}};
 try{
   const root=resolveCogentiaRoot(env);
   if(!root)throw Error("cogentia_root_missing");
   const module=await import(pathToFileURL(path.join(root,"scripts/lib/commissioned-work-calendar-runtime.js")).href);
   return module.createCommissionedWorkCalendarRuntime({env,node_id});
 }catch{
   // No secrets or local paths in ONA log. Other ONA jobs remain available.
   return {enabled:false,reason:"commissioned_wake_runtime_unavailable",close:async()=>{}};
 }
}
