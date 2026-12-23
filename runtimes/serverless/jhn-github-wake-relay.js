// The original GitHub handler is responsible for HMAC, allowlist and durable COP append.
// The relay sees only a minimal observation after a successful append, never a grant.
const endpoint = "http://127.0.0.1:8794/node/cop";
const supported = new Set(["issues","issue_comment","workflow_run","push"]);

export function githubWakeHint(receipt,payload) {
  if (receipt?.accepted !== true || receipt.durable !== "appended" ||
      receipt.allowlist !== "allowed" || !supported.has(receipt.event) ||
      payload?.repository?.full_name !== receipt.repository) return null;
  const common = {delivery_id:receipt.delivery_id,repository:receipt.repository,event:receipt.event,action:payload.action};
  if(receipt.event==="push"){
    if(payload.deleted!==false || typeof payload.ref!=="string" ||
       !/^refs\/heads\/[A-Za-z0-9._/-]{1,200}$/.test(payload.ref) ||
       typeof payload.after!=="string" || !/^[a-f0-9]{40}$/.test(payload.after) || /^0+$/.test(payload.after)) return null;
    return {...common,action:"updated",ref:payload.ref,after:payload.after};
  }
  if (receipt.event === "workflow_run") {
    if (payload.action !== "completed") return null;
    const run=payload.workflow_run;
    if (!run) return null;
    return {...common,workflow_run_id:run.id,workflow_name:payload.workflow?.name ?? run.name,
      run_attempt:run.run_attempt,conclusion:run.conclusion};
  }
  if (!Number.isSafeInteger(payload.issue?.number)) return null;
  return {...common,issue:payload.issue.number};
}

export async function relayGithubWake(hint,{token,fetchImpl=fetch}={}) {
  if (!hint) return {status:"not_applicable"};
  if (!token) return {status:"disabled"};
  // A missing response does not establish that admission failed. Reconcile
  // once using exactly the same observation identity: ONA deduplicates it
  // durably. Do not retry definitive HTTP rejection or extend each deadline.
  const body=JSON.stringify({id:"github-wake:"+hint.delivery_id,packet_type:"cop/node.github-observation.v1",payload:hint});
  for(let attempt=0;attempt<2;attempt++){
    try {
      const response=await fetchImpl(endpoint,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(2000),
        headers:{"content-type":"application/json",authorization:"Bearer "+token},
        body,
      });
      if(!response.ok)return {status:"deferred",error:"ona_http_"+response.status,
        ...(attempt>0?{admission:"unknown"}:{})};
      const result=await response.json();
      if(result.ok!==true || result.authorized!==false || !Number.isSafeInteger(result.matched) ||
         !Number.isSafeInteger(result.woken) || !Number.isSafeInteger(result.duplicates) ||
         result.matched!==result.woken+result.duplicates || result.woken<0 || result.duplicates<0){
        if(attempt===0)continue;
        return {status:"deferred",error:"invalid_ona_receipt",admission:"unknown"};
      }
      return {status:"reconciled",matched:result.matched,woken:result.woken,duplicates:result.duplicates};
    }catch{
      if(attempt===1)return {status:"deferred",error:"ona_receipt_unobserved",admission:"unknown"};
    }
  }
}

export async function handleGithubWithWake(request,{ingress,token,fetchImpl=fetch}) {
  // No extra buffering or dependency when the owner has not activated relay.
  if (!token || request.method!=="POST" || !supported.has(request.headers.get("x-github-event"))) {
    return ingress(request,{});
  }
  const copy=request.clone();
  const response=await ingress(request,{});
  const discard=()=>{ void copy.body?.cancel().catch(()=>{}); };
  if (response.status!==202) { discard(); return response; }
  let receipt,hint;
  try {
    receipt=await response.clone().json();
    if (receipt.durable!=="appended" || receipt.allowlist!=="allowed") {
      discard(); return response;
    }
    hint=githubWakeHint(receipt,await copy.json());
  } catch { discard(); return response; }
  if (!hint) return response;
  const wake=await relayGithubWake(hint,{token,fetchImpl});
  // Transport success of the original durable observation is independent of wake.
  // The existing periodic job reconciles even if this optional hint fails.
  return new Response(JSON.stringify({...receipt,wake}),{status:response.status,headers:response.headers});
}
