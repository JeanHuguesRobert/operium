#!/usr/bin/env python3
"""Bounded local emergency recovery; no browser content or credentials."""
import fcntl
from collections import Counter
import json
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import subprocess
import sys
import time
import urllib.request

GIB = 1024 ** 3
SLICE = Path('/sys/fs/cgroup/system.slice/system-hosted\\x2dbrowser.slice')
POLICY = Path('/etc/operium/hosted-browser')
RUNTIME = Path('/run/operium-renderer-homeostasis')
BRAVE = Path('/opt/brave.com/brave/brave')
OPT_IN = b'emergency-renderer-recovery-v1\n'
USER_RE = re.compile(r'hosted-[a-z0-9_-]+\Z')


def read_psi(path):
    line, = [l.split() for l in path.read_text().splitlines() if l.startswith('full ')]
    fields = dict(v.split('=', 1) for v in line[1:])
    a, b = float(fields['avg10']), float(fields['avg60'])
    if not (0 <= a <= 100 and 0 <= b <= 100):
        raise ValueError('invalid PSI')
    return a, b


def pressure():
    current = int((SLICE / 'memory.current').read_text())
    high = int((SLICE / 'memory.high').read_text())
    if high <= 0 or current < 0:
        raise ValueError('invalid memory limit')
    return dict(ratio=current/high, memory=read_psi(Path('/proc/pressure/memory')),
                io=read_psi(Path('/proc/pressure/io')),
                slice_memory=read_psi(SLICE/'memory.pressure'),
                slice_io=read_psi(SLICE/'io.pressure'))


def pressure_gates(p):
    # A saturated resource may be memory OR IO. Require corroboration in
    # the browser slice for the same resource; host stalls alone are insufficient.
    return dict(occupancy=p['ratio'] >= .95,
                memory=p['memory'][0] >= 20 and p['memory'][1] >= 10
                       and p['slice_memory'][0] >= 20,
                io=p['io'][0] >= 50 and p['io'][1] >= 30
                   and p['slice_io'][0] >= 50)


def severe(p):
    gates=pressure_gates(p)
    return gates['occupancy'] and (gates['memory'] or gates['io'])


def recovered(p):
    return p['ratio'] < .85 and all(a < 5 and b < 5 for a,b in
        (p['memory'], p['io'], p['slice_memory'], p['slice_io']))


def unit_identity(user):
    unit = 'hosted-browser@'+user+'.service'
    raw = subprocess.check_output(['/usr/bin/systemctl','show',unit,
          '-p','User','-p','MainPID','-p','ControlGroup','-p','ActiveState'],
          text=True, timeout=3)
    v = dict(s.split('=',1) for s in raw.splitlines() if '=' in s)
    group = str(SLICE.relative_to('/sys/fs/cgroup'))+'/'+unit
    if (v['User'] != user or v['ControlGroup'] != '/'+group
            or v['ActiveState'] != 'active' or int(v['MainPID']) <= 1):
        raise ValueError('unexpected unit identity')
    return int(v['MainPID']), '/'+group


def process_start(pid):
    fields = (Path('/proc')/str(pid)/'stat').read_text().rsplit(')',1)[1].split()
    return int(fields[19])


def target_gone(key):
    try:
        return process_start(key[0]) != key[1]
    except (FileNotFoundError, ProcessLookupError):
        return True
    except (OSError, ValueError, IndexError):
        return False


def cdp_healthy(port):
    try:
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open('http://127.0.0.1:'+str(port)+'/json/version',timeout=2) as response:
            return response.status==200 and bool(json.loads(response.read(16384)).get('Browser'))
    except (OSError, ValueError, AttributeError):
        return False


def renderer_role(raw):
    # Linux normally exposes NUL-separated argv. Brave also rewrites its
    # process title into one space-separated string followed by one NUL.
    # Accept only the observed executable + exact role prefix in that form.
    args = raw.split(b'\0')
    if len(args)==2 and args[1]==b'':
        prefix=os.fsencode(BRAVE)+b' --type=renderer'
        if not (args[0]==prefix or args[0].startswith(prefix+b' ')):
            return False
        args=args[0].split(b' ')
    roles=[a for a in args if a.startswith(b'--type=')]
    return roles==[b'--type=renderer']


def renderer(pid, uid, group, reasons=None):
    def reject(reason):
        if reasons is not None:
            reasons[reason]+=1
        return None

    p = Path('/proc')/str(pid)
    try:
        # Field 22, after the final closing parenthesis in /proc/PID/stat.
        fields = (p/'stat').read_text().rsplit(')',1)[1].split()
        status = dict(l.split(':',1) for l in (p/'status').read_text().splitlines() if ':' in l)
        if status['Uid'].split() != [str(uid)]*4:
            return reject('uid_mismatch')
        if (p/'cgroup').read_text().strip() != '0::'+group:
            return reject('cgroup_mismatch')
        if not os.path.samefile(p/'exe',BRAVE):
            return reject('executable_mismatch')
        if not renderer_role((p/'cmdline').read_bytes()):
            return reject('role_unrecognized')
        rss = status['VmRSS'].split()
        if len(rss)!=2 or rss[1]!='kB':
            return reject('rss_invalid')
        return dict(pid=pid,start=int(fields[19]),rss=int(rss[0])*1024,state=fields[0])
    except (FileNotFoundError, ProcessLookupError):
        return reject('process_disappeared')
    except (PermissionError, KeyError, ValueError, IndexError, OSError):
        return reject('identity_unavailable')


def choose(renderers, parent):
    ordered = sorted((r for r in renderers if r['pid'] != parent),key=lambda r:r['rss'],reverse=True)
    if not ordered:
        return None
    r = ordered[0]
    runner = ordered[1]['rss'] if len(ordered)>1 else 0
    if r['state'] != 'D' or r['rss'] < 2*GIB or r['rss'] < 2*runner:
        return None
    return r


def identity(r):
    return [r['pid'],r['start']] if r else None


def decide(state, p, candidate, parent, now):
    # A previous attempt remains latched until independently observed recovery;
    # neither elapsed cooldown alone nor a new candidate can authorize another.
    if state.get('phase') == 'attempted':
        if recovered(p) and state.get('observed_recovery') is True and now-state['at'] >= 300:
            return 'rearm', {}
        return 'latched', state
    if not severe(p) or not candidate:
        return 'no_candidate', {}
    key = identity(candidate)
    if state.get('phase')=='pending' and state.get('candidate')==key and state.get('parent')==parent:
        elapsed=now-state['at']
        if 20 <= elapsed <= 120:
            return 'eligible', state
        if 0 <= elapsed < 20:
            return 'pending', state
    return 'pending', dict(phase='pending',candidate=key,parent=parent,at=now)


def protected_dir(path):
    s=path.lstat()
    return stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode & 0o022


def enabled(user):
    path=POLICY/(user+'.renderer-recovery')
    try:
        if not protected_dir(POLICY):
            return False
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            s=os.fstat(f.fileno())
            return (stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1
                    and not s.st_mode&0o022 and f.read(128)==OPT_IN)
    except OSError:
        return False


def emit(user,event,**values):
    # The existing systemd journal is the receipt surface; never log cmdline.
    print(json.dumps(dict(event=event,user=user,**values),sort_keys=True),flush=True)


def save(path,state):
    temp=path.with_suffix('.tmp')
    fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_TRUNC|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as f:
        json.dump(state,f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp,path)


def tick(user, port):
    if os.geteuid()!=0 or not USER_RE.fullmatch(user) or not 9223 <= port <= 19221:
        raise ValueError('root watchdog and exact workspace required')
    p=pressure()
    # Cheap healthy path, including for non-enrolled workspaces.
    if not enabled(user):
        if severe(p):
            emit(user,'renderer_recovery_not_enrolled')
        return
    RUNTIME.mkdir(mode=0o700,exist_ok=True)
    if not protected_dir(RUNTIME) or RUNTIME.stat().st_mode&0o077:
        raise ValueError('unprotected runtime')
    path=RUNTIME/(user+'.json')
    lock=os.open(RUNTIME/(user+'.lock'),os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        state=json.loads(path.read_text()) if path.exists() else {}
        parent,group=unit_identity(user)
        uid=pwd.getpwnam(user).pw_uid
        candidate=None
        if not severe(p) and p['ratio'] >= .95:
            emit(user,'renderer_recovery_pressure_inhibited',gates=pressure_gates(p),pressure=p)
        if severe(p):
            ids={int(x) for x in (Path('/sys/fs/cgroup'+group)/'cgroup.procs').read_text().split()}
            if len(ids)>1024:
                raise ValueError('process budget exceeded')
            reasons=Counter()
            renderers=[r for pid in ids if (r:=renderer(pid,uid,group,reasons))]
            candidate=choose(renderers,parent)
            if not candidate:
                largest=max(renderers,key=lambda r:r['rss'],default=None)
                emit(user,'renderer_recovery_no_candidate',process_count=len(ids),
                     recognized=len(renderers),rejected=dict(reasons),
                     largest_rss_bytes=largest['rss'] if largest else None,
                     largest_state=largest['state'] if largest else None)
        now=time.monotonic()
        result,next_state=decide(state,p,candidate,parent,now)
        if state.get('phase')=='attempted':
            # Verify only observed facts; keep action budget latched even if
            # pressure remains or the browser parent changed.
            same_parent=parent==state['parent'] and process_start(parent)==state.get('parent_start')
            if recovered(p) and same_parent and target_gone(state['candidate']) and not state.get('observed_recovery') and cdp_healthy(port):
                emit(user,'renderer_pressure_recovered',parent=parent,pid=state['candidate'][0],pressure=p,cdp=True)
                next_state={**next_state,'observed_recovery':True} if next_state else {}
        if result!='eligible':
            if next_state!=state:
                save(path,next_state)
            if result=='pending' and next_state!=state:
                emit(user,'renderer_candidate',pid=candidate['pid'],rss_bytes=candidate['rss'])
            return
        # A pidfd pins the process incarnation. Recheck all gates after opening.
        fd=os.pidfd_open(candidate['pid'])
        try:
            fresh=renderer(candidate['pid'],uid,group)
            if (not enabled(user) or unit_identity(user)!=(parent,group)
                    or identity(fresh)!=identity(candidate) or fresh['state']!='D'
                    or fresh['rss']<2*GIB or not severe(pressure())):
                emit(user,'renderer_recovery_aborted_identity_or_pressure')
                return
            attempt=dict(phase='attempted',candidate=identity(candidate),parent=parent,parent_start=process_start(parent),at=now)
            save(path,attempt)
            emit(user,'renderer_recovery_intent',pid=candidate['pid'],rss_bytes=fresh['rss'],parent=parent,pressure=p)
            signal.pidfd_send_signal(fd,signal.SIGKILL)
            emit(user,'renderer_signal_dispatched',pid=candidate['pid'])
        finally:
            os.close(fd)
    finally:
        os.close(lock)


if __name__=='__main__':
    try:
        tick(sys.argv[1],int(sys.argv[2]))
    except (OSError,ValueError,KeyError,IndexError,TypeError,subprocess.SubprocessError) as e:
        # Unknown evidence is a non-action; let the listener watchdog continue.
        print(json.dumps(dict(event='renderer_recovery_unavailable',error=type(e).__name__)),flush=True)
