import test from 'node:test';
import assert from 'node:assert/strict';
import {publicationResult,runScheduledHeartbeat} from './ops/reconcile-living-book-publication.mjs';
const a='a'.repeat(40),book='fixture',item={book_id:book,outcome:'CURRENT_VERIFIED',release:'fixture-release',tree_sha256:'b'.repeat(64)};
const r={corpus_revision:a,delivery:{freshness:'EXACT_REVISION',build_revision:a,transport:{provider:'local-filesystem'}},books:[item],publication_attempts:[{book_id:book,ok:true,status:'CURRENT_VERIFIED'}]};
test('current result requires exact local revision and explicit selected book',()=>{
 assert.equal(publicationResult(r,book).detail.state,'current');
 assert.equal(publicationResult(r,'other').ok,false);
 assert.equal(publicationResult({...r,delivery:{...r.delivery,build_revision:'c'.repeat(40)}},book).ok,false);
 assert.equal(publicationResult({...r,delivery:{...r.delivery,transport:{provider:'github-actions'}}},book).ok,false);
});
test('new activation requires a durable HTTPS receipt, not merely a prepared release',()=>{
 const prepared={...r,books:[{...item,outcome:'RELEASE_PREPARED'}]};
 assert.equal(publicationResult(prepared,book).ok,false);
 const broker={effect_state:'verified',live:{status:'LIVE_VERIFIED',receipt_persisted:true,book_id:book,release:item.release,receipt_sha256:'d'.repeat(64)}};
 const good={...prepared,publication_attempts:[{book_id:book,ok:true,broker}]};
 assert.equal(publicationResult(good,book).detail.state,'verified');
 for(const live of [{...broker.live,receipt_persisted:false},{...broker.live,release:'other'}])
  assert.equal(publicationResult({...good,publication_attempts:[{book_id:book,ok:true,broker:{...broker,live}}]},book).ok,false);
});

test('unrecognized source or profile cannot start a publication worker',async()=>{
 for(const args of [[],['fixture','cogentia'],['fixture','other','projects/fixture/deploy/publication-profiles.json'],['fixture','cogentia','../profile.json']])
  assert.equal((await runScheduledHeartbeat({args})).error,'invalid_publication_target');
});
