// Pure projection of qualified capability evidence. No IO, clock reads,
// incident persistence, authority issuance or repair. The caller supplies
// trusted observation facts (not visitor-controlled test declarations).
import { createHash } from "node:crypto";

const schema = "operium.capability-evidence/v1";
const fields = ["node", "service", "profile", "capability", "policy"];
const token = x => typeof x === "string" && /^[a-zA-Z0-9._:/@-]{1,160}$/.test(x);
const results = new Set(["positive", "negative", "unknown", "cached", "refused"]);
const expectations = new Set(["nominal", "expected_degradation", "not_expected", "unknown"]);
const origins = new Set(["ordinary", "reality_test", "unqualified"]);
const digest = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const byText = (a,b) => a < b ? -1 : a > b ? 1 : 0;

export function normalizeCapabilityEvidence(raw) {
  if (raw?.schema !== schema || !token(raw.id) ||
      !fields.every(k => token(raw.scope?.[k])) ||
      typeof raw.at !== "string" || !Number.isFinite(Date.parse(raw.at)) ||
      !results.has(raw.result) || !expectations.has(raw.expectation) ||
      !origins.has(raw.origin) || !token(raw.evidence_ref) ||
      (raw.reason != null && !token(raw.reason)) ||
      (raw.expected_reason != null && !token(raw.expected_reason)))
    throw Error("invalid_capability_evidence");
  if (raw.expectation === "expected_degradation" &&
      (raw.origin !== "reality_test" || !token(raw.expected_reason)))
    throw Error("invalid_negative_test_expectation");
  // Unknown policy is not a warrant to classify a failure as an incident
  // or a success as a recovery in some other policy.
  if (raw.scope.policy === "unknown" && raw.expectation === "nominal")
    throw Error("nominal_policy_unqualified");
  const scope = Object.fromEntries(fields.map(k => [k, raw.scope[k]]));
  return { schema, id:raw.id, scope, at:new Date(raw.at).toISOString(),
    result:raw.result, expectation:raw.expectation, origin:raw.origin,
    evidence_ref:raw.evidence_ref, reason:raw.reason ?? null,
    expected_reason:raw.expected_reason ?? null };
}

function classify(f) {
  if (f.expectation === "expected_degradation")
    return f.result === "negative" && f.reason === f.expected_reason
      ? "expected_test_matched" : "test_needs_review";
  if (f.expectation === "nominal" && f.result === "negative")
    return "failure";
  if (f.expectation === "nominal" && f.result === "positive")
    return "positive";
  if (f.result === "negative" && f.expectation !== "not_expected")
    return "expectation_unqualified";
  return "neutral";
}

const ref = f => ({id:f.id, at:f.at, evidence_ref:f.evidence_ref, reason:f.reason});

// Replay all retained/admitted facts, not a sliding dashboard window alone.
// Late facts are sorted by occurrence time. Episode IDs are derived from
// the first failure in the reconstructed chronology; if late evidence
// changes that anchor, persistence must reconcile the previous projection.
export function projectCapabilityEpisodes(facts, {coverage="complete", now}={}) {
  if (!Array.isArray(facts) || !["complete","partial","unknown"].includes(coverage) ||
      typeof now !== "string" || !Number.isFinite(Date.parse(now)))
    throw Error("invalid_capability_projection_input");
  const observedAt = new Date(now).toISOString();
  const unique = new Map(), duplicates = new Set();
  for (const raw of facts) {
    const f = normalizeCapabilityEvidence(raw);
    if (f.at > observedAt) throw Error("future_capability_evidence");
    const prior = unique.get(f.id);
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(f))
        throw Error("conflicting_capability_evidence_identity");
      duplicates.add(f.id);
      continue;
    }
    unique.set(f.id, f);
  }
  const groups = new Map();
  for (const f of unique.values()) {
    const key = digest(f.scope);
    if (!groups.has(key)) groups.set(key, {key, scope:f.scope, facts:[]});
    groups.get(key).facts.push(f);
  }
  const scopes = [];
  for (const g of groups.values()) {
    const ordered = g.facts.sort((a,b)=>byText(a.at,b.at)||byText(a.id,b.id));
    const episodes = [], reviews = [];
    let open = null, latestPositive = null, matchedTests = 0;
    for (let i=0; i<ordered.length;) {
      const at = ordered[i].at;
      let j=i+1;
      while (j<ordered.length && ordered[j].at===at) j++;
      const batch = ordered.slice(i,j).map(f=>({f,kind:classify(f)}));
      const failures = batch.filter(x=>x.kind==="failure");
      const positives = batch.filter(x=>x.kind==="positive");
      for (const {f,kind} of batch) {
        if (kind==="expected_test_matched") matchedTests++;
        else if (kind==="test_needs_review" || kind==="expectation_unqualified")
          reviews.push({...ref(f), classification:kind});
      }
      for (const {f} of failures) {
        if (!open) {
          open={id:"capability-episode:"+digest([g.key,f.id]),state:"open",
            previous_episode_id:episodes.at(-1)?.id??null,
            opened_at:f.at,first_failure:ref(f),last_failure:ref(f),
            occurrences:0,failures:[],recovery:null,cause_resolution:"not_attested"};
          episodes.push(open);
        }
        open.failures.push(ref(f));
        open.occurrences++;
        open.last_failure=ref(f);
      }
      // Equal-time positive/negative evidence has no proven order.
      // Keep the failure open, expose the ambiguity, don't invent recovery.
      if (positives.length && failures.length) {
        for (const {f} of positives) reviews.push({...ref(f),classification:"simultaneous_conflicting_evidence"});
      } else if (positives.length) {
        latestPositive=ref(positives[0].f);
        if(open && latestPositive.at>open.last_failure.at) {
          open.state="recovered";
          open.recovery=latestPositive;
          open=null;
        }
      }
      i=j;
    }
    scopes.push({scope:g.scope,scope_key:g.key,latest_fact:ref(ordered.at(-1)),
      latest_positive:latestPositive,matched_expected_tests:matchedTests,
      review_facts:reviews,episodes,operational_state:open?"open":
        reviews.length?"review_evidence":episodes.length?"recovery_observed":
        latestPositive?"positive_observed":"not_attested"});
  }
  scopes.sort((a,b)=>byText(a.scope_key,b.scope_key));
  return {schema:"operium.capability-episodes/v1",observed_at:observedAt,
    coverage,observation_count:unique.size,duplicate_id_count:duplicates.size,
    open_count:scopes.reduce((n,s)=>n+s.episodes.filter(e=>e.state==="open").length,0),
    review_count:scopes.reduce((n,s)=>n+s.review_facts.length,0),
    scopes};
}
