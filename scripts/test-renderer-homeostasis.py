import importlib.util
from pathlib import Path
import unittest
import tempfile
import json
from types import SimpleNamespace
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('renderer_homeostasis',Path(__file__).resolve().parents[1]/'templates/hosted-browser/renderer-homeostasis.py')
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def sample(ratio=.99, memory=(41,38),io=(91,85)):
    return dict(ratio=ratio,memory=memory,io=io,slice_memory=memory,slice_io=io)

def proc(pid=11,rss=3*m.GIB,state='D',start=123):
    return dict(pid=pid,rss=rss,state=state,start=start)

class Policy(unittest.TestCase):
    def test_incident_and_recovery(self):
        self.assertTrue(m.severe(sample()))
        normal=sample(.7,(0,0),(0,0))
        self.assertTrue(m.recovered(normal))
        self.assertFalse(m.severe(normal))
        self.assertFalse(m.severe(sample(.8)))
        self.assertFalse(m.severe(sample(.99,(0,38),(0,85))))
    def test_independent_pressure_paths(self):
        # Actual missed 14 December incident: IO severe, memory below threshold.
        observed=dict(ratio=1.0,memory=(11.59,11.80),io=(82.52,80.09),
                      slice_memory=(10.42,11.29),slice_io=(87.24,86.96))
        self.assertEqual(m.pressure_gates(observed),
                         dict(occupancy=True,memory=False,io=True))
        self.assertTrue(m.severe(observed))
        self.assertTrue(m.severe(sample(.99,(41,38),(0,0))))
        self.assertFalse(m.severe({**observed,'slice_io':(5,5)}))
        self.assertFalse(m.severe({**observed,'io':(82,5)}))
        self.assertFalse(m.severe({**observed,'ratio':.94}))
        self.assertFalse(m.severe(sample(.99,(0,0),(0,0))))
        candidate=proc(rss=2415808*1024)
        action,state=m.decide({},observed,candidate,99,100)
        self.assertEqual(action,'pending')
        self.assertEqual(m.decide(state,observed,candidate,99,135)[0],'eligible')
        self.assertEqual(m.decide(state,{**observed,'ratio':.8},candidate,99,135)[0],'no_candidate')

    def test_renderer_role_native_and_brave_flattened(self):
        nul=bytes([0])
        exe=b'/opt/brave.com/brave/brave'
        self.assertTrue(m.renderer_role(nul.join([exe,b'--type=renderer',b'--example=fixture',b''])))
        self.assertTrue(m.renderer_role(exe+b' --type=renderer --example=fixture'+nul))
        self.assertFalse(m.renderer_role(exe+b' --type=renderer-other'+nul))
        self.assertFalse(m.renderer_role(exe+b' --type=gpu-process --type=renderer'+nul))
        self.assertFalse(m.renderer_role(exe+b' --type=renderer --type=gpu-process'+nul))
        self.assertFalse(m.renderer_role(b'/other/exe --type=renderer'+nul))
        self.assertFalse(m.renderer_role(exe+b' --example=--type=renderer'+nul))
        self.assertFalse(m.renderer_role(exe+b' --type=renderer'))
        self.assertFalse(m.renderer_role(nul.join([exe,b'--type=gpu-process',b'--type=renderer',b''])))

    def test_candidate(self):
        r=proc()
        self.assertEqual(m.choose([r,proc(12,m.GIB)],99),r)
        self.assertIsNone(m.choose([r,proc(12,2*m.GIB)],99))
        self.assertIsNone(m.choose([r],11))
        self.assertIsNone(m.choose([proc(state='S')],99))
        self.assertIsNone(m.choose([proc(rss=m.GIB)],99))
    def test_two_samples_same_incarnation(self):
        r=proc()
        a,s=m.decide({},sample(),r,99,100)
        self.assertEqual(a,'pending')
        self.assertEqual(m.decide(s,sample(),r,99,110)[0],'pending')
        self.assertEqual(m.decide(s,sample(),r,99,130)[0],'eligible')
        self.assertEqual(m.decide(s,sample(),proc(start=124),99,130)[0],'pending')
        self.assertEqual(m.decide(s,sample(),r,98,130)[0],'pending')
        self.assertEqual(m.decide(s,sample(),r,99,230)[0],'pending')
    def test_one_attempt_latch(self):
        s=dict(phase='attempted',candidate=[11,123],parent=99,at=100)
        normal=sample(.7,(0,0),(0,0))
        self.assertEqual(m.decide(s,sample(),proc(12),99,1000)[0],'latched')
        self.assertEqual(m.decide(s,normal,None,99,399)[0],'latched')
        self.assertEqual(m.decide(s,normal,None,99,400)[0],'latched')
        self.assertEqual(m.decide({**s,'observed_recovery':True},normal,None,99,400),('rearm',{}))

    def test_missing_process_is_distinct_from_unknown(self):
        with patch.object(m,'process_start',side_effect=FileNotFoundError):
            self.assertTrue(m.target_gone([11,123]))
        with patch.object(m,'process_start',side_effect=PermissionError):
            self.assertFalse(m.target_gone([11,123]))
        with patch.object(m,'process_start',return_value=123):
            self.assertFalse(m.target_gone([11,123]))
        with patch.object(m,'process_start',return_value=124):
            self.assertTrue(m.target_gone([11,123]))

    def test_not_enrolled_does_not_inspect_or_act(self):
        with patch.object(m.os,'geteuid',return_value=0), patch.object(m,'pressure',return_value=sample()), patch.object(m,'enabled',return_value=False), patch.object(m,'emit'), patch.object(m,'unit_identity') as unit, patch.object(m.signal,'pidfd_send_signal') as action:
            m.tick('hosted-fixture',9223)
            unit.assert_not_called()
            action.assert_not_called()

    def test_tick_records_intent_before_simulated_dispatch_and_latches(self):
        with tempfile.TemporaryDirectory() as d:
            runtime=Path(d)/'state'
            group='/fixture'
            user='hosted-fixture'
            path=runtime/(user+'.json')
            read_text=Path.read_text
            def read_fixture(p,*args,**kw):
                if str(p)=='/sys/fs/cgroup/fixture/cgroup.procs':
                    return '11'
                return read_text(p,*args,**kw)
            def dispatch(fd,sig):
                self.assertEqual(json.loads(path.read_text())['phase'],'attempted')
                self.assertEqual(sig,m.signal.SIGKILL)
            with patch.object(m,'RUNTIME',runtime), patch.object(m,'protected_dir',return_value=True), patch.object(m.os,'geteuid',return_value=0), patch.object(m,'pressure',return_value=sample()), patch.object(m,'enabled',return_value=True), patch.object(m,'unit_identity',return_value=(99,group)), patch.object(m.pwd,'getpwnam',return_value=SimpleNamespace(pw_uid=1001)), patch.object(m,'renderer',return_value=proc()), patch.object(m,'process_start',return_value=500), patch.object(Path,'read_text',read_fixture), patch.object(m,'emit'), patch.object(m.os,'pidfd_open',side_effect=lambda pid:m.os.open('/dev/null',m.os.O_RDONLY)), patch.object(m.signal,'pidfd_send_signal',side_effect=dispatch) as action:
                with patch.object(m.time,'monotonic',return_value=100):
                    m.tick(user,9223)
                action.assert_not_called()
                with patch.object(m.time,'monotonic',return_value=130):
                    m.tick(user,9223)
                self.assertEqual(action.call_count,1)
                with patch.object(m.time,'monotonic',return_value=160):
                    m.tick(user,9223)
                self.assertEqual(action.call_count,1)

if __name__=='__main__':
    unittest.main()
