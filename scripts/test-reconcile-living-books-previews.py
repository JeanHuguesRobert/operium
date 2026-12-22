#!/usr/bin/env python3
"""Exercise actual Git projection commit/push/recovery on a disposable remote."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

spec=importlib.util.spec_from_file_location("previews",Path(__file__).parent/"ops/reconcile-living-books-previews.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

BUILDER = '''import hashlib,json,subprocess
from pathlib import Path
root=Path.cwd()
source=(root/"source.md").read_text()
names=["manifest.json","index.html","capable.html","capable.pdf","capable.epub","capable-formats.json"]
files={}
for name in names:
 p=root/"previews/en-preparation"/name
 p.parent.mkdir(parents=True,exist_ok=True)
 p.write_text(source+name)
 data=p.read_bytes()
 files[str(p.relative_to(root))]={"sha256":hashlib.sha256(data).hexdigest(),"bytes":len(data)}
print(json.dumps({"schema":"living-books.preview-build/v1","outcome":"BUILD_VERIFIED",
 "source_revision":subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip(),
 "files":files,"publication":"not_attempted"}))
'''

class Test(unittest.TestCase):
 def test_real_git_commit_and_current_recovery(self):
  with tempfile.TemporaryDirectory() as td:
   root=Path(td); remote=root/"remote.git"; repo=root/"repo"; state=root/"state";state.mkdir()
   (state/"build.lock").touch()
   def git(*args):
    return subprocess.check_output(["git","-C",str(repo),*args],stderr=subprocess.DEVNULL,text=True).strip()
   subprocess.run(["git","init","--bare","--initial-branch=main",str(remote)],check=True,capture_output=True)
   subprocess.run(["git","clone",str(remote),str(repo)],check=True,capture_output=True)
   git("config","user.name","Projection fixture");git("config","user.email","fixture@example.invalid")
   for name,content in {"source.md":"published source",
     "scripts/ops/build-living-books-previews.py":BUILDER,
     "projects/capable/site/editorial-indexes.json":'{"indexes":[]}'}.items():
    p=repo/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(content)
   git("add",".");git("commit","-m","fixture");git("push","-u","origin","main")
   original=git("rev-parse","HEAD")
   (repo/"source.md").write_text("unpublished editorial WIP")
   r=m.reconcile(state,repo,repo)
   self.assertEqual(r["detail"]["state"],"verified")
   active=r["detail"]["active"];self.assertNotEqual(active,original)
   self.assertEqual(git("rev-parse",active+"^"),original)
   self.assertEqual(git("show",active+":source.md"),"published source")
   self.assertEqual((repo/"source.md").read_text(),"unpublished editorial WIP")
   self.assertFalse(m.local_branch(repo));self.assertFalse((state/"preview-stage").exists())
   self.assertEqual(m.reconcile(state,repo,repo)["detail"]["state"],"current")
   # Simulate lost local receipt after a completed push; rebuild from the
   # observed remote state, without producing a second publication.
   (state/"preview-latest.json").unlink()
   self.assertEqual(m.reconcile(state,repo,repo)["detail"]["state"],"current")
   self.assertEqual(m.m.remote_main(repo),active)
   # A false receipt cannot acknowledge current bytes.
   p=state/"preview-latest.json";r=json.loads(p.read_text())
   r["files"]["previews/en-preparation/capable.html"]["sha256"]="0"*64
   p.write_text(json.dumps(r))
   self.assertEqual(m.reconcile(state,repo,repo)["detail"]["state"],"current")
   self.assertNotEqual(json.loads(p.read_text())["files"]["previews/en-preparation/capable.html"]["sha256"],"0"*64)
   self.assertEqual(m.m.remote_main(repo),active)

 def test_renderer_failure_is_bounded_and_new_source_repairs_forward(self):
  with tempfile.TemporaryDirectory() as td:
   root=Path(td); remote=root/'remote.git'; repo=root/'repo'; state=root/'state';state.mkdir();(state/'build.lock').touch()
   def git(*args):
    return subprocess.check_output(['git','-C',str(repo),*args],stderr=subprocess.DEVNULL,text=True).strip()
   subprocess.run(['git','init','--bare','--initial-branch=main',str(remote)],check=True,capture_output=True)
   subprocess.run(['git','clone',str(remote),str(repo)],check=True,capture_output=True)
   git('config','user.name','Projection fixture');git('config','user.email','fixture@example.invalid')
   builder=repo/'scripts/ops/build-living-books-previews.py';builder.parent.mkdir(parents=True)
   builder.write_text('raise SystemExit(7)')
   index=repo/'projects/capable/site/editorial-indexes.json';index.parent.mkdir(parents=True);index.write_text('{"indexes":[]}')
   (repo/'source.md').write_text('fixture')
   git('add','.');git('commit','-m','broken builder');git('push','-u','origin','main');original=git('rev-parse','HEAD')
   for count in (1,2,2):
    r=m.reconcile(state,repo,repo);self.assertFalse(r['ok']);self.assertEqual(r['detail']['build_runs'],count)
    self.assertEqual(r['detail']['recovery_exhausted'],count==2);self.assertEqual(m.m.remote_main(repo),original)
    self.assertFalse((state/'preview-stage').exists());self.assertFalse(m.local_branch(repo))
   builder.write_text(BUILDER);git('add','--',str(builder));git('commit','-m','fix forward');git('push','origin','main')
   r=m.reconcile(state,repo,repo);self.assertEqual(r['detail']['state'],'verified');self.assertFalse((state/'preview-failure.json').exists())

if __name__=="__main__":unittest.main()
