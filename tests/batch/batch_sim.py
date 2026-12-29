"""Tiny interpreter for the subset of cmd.exe batch that install.bat / start.bat use.

It tests CONTROL FLOW (labels, goto, call, if, set, exit codes) against simulated machines.
It cannot reproduce Windows quirks; it complements, not replaces, a run on real Windows.
"""
import re, sys

class Machine:
    def __init__(self, tools=(), winget=True, winget_installs=True, npm_rc=0, build_rc=0, node_ok=True, py_ok=True, gpu=True, lock=True, exist=()):
        self.tools=set(tools); self.winget=winget; self.winget_installs=winget_installs
        self.npm_rc=npm_rc; self.build_rc=build_rc; self.gpu=gpu; self.lock=lock; self.exist=set(exist)
        self.log=[]; self.env={}
    def run(self, cmd, env):
        c=cmd.strip(); low=c.lower(); self.log.append(c)
        w=low.split()
        if not w: return 0
        exe=w[0]
        if exe in ('py','python'):
            return 0 if ('python' in self.tools) else 9009
        if exe=='git': return 0 if 'git' in self.tools else 9009
        if exe=='ffmpeg': return 0 if 'ffmpeg' in self.tools else 9009
        if exe=='node': return 0 if 'node' in self.tools else 9009
        if exe=='nvidia-smi': return 0 if self.gpu else 9009
        if exe=='winget':
            if not self.winget: return 9009
            if 'install' in w:
                i=w.index('--id'); pid=w[i+1]
                if self.winget_installs:
                    for k,t in (('python','python'),('git','git'),('ffmpeg','ffmpeg'),('nodejs','node')):
                        if k in pid: self.tools.add(t)
                return 0
            return 0
        if exe=='npm':
            self.log[-1]+=f'  [SKIP_ELECTRON={env.get("ELECTRON_SKIP_BINARY_DOWNLOAD","unset")}]'
            if 'ci' in w or 'install' in w: return self.npm_rc
            if 'build' in w: return self.build_rc
            return 0
        if exe=='powershell': return 0
        raise RuntimeError('unknown command: '+c)

def expand(s, env, args):
    s=s.replace('%~dp0','C:\\app\\')
    s=re.sub(r'%~(\d)',lambda m:args[int(m.group(1))] if int(m.group(1))<len(args) else '',s)
    s=re.sub(r'%ERRORLEVEL%',str(env.get('__rc',0)),s,flags=re.I)
    return re.sub(r'%([A-Za-z_]+)%',lambda m:env.get(m.group(1).upper(),''),s)

def strip_redir(c):
    return re.sub(r'\s*(>>?\s*\S+|2>\S+|2>&1)','',c)

def interpret(path, argv, machine, max_steps=20000):
    lines=[l.rstrip('\r\n') for l in open(path,newline='')]
    labels={}
    for i,l in enumerate(lines):
        m=re.match(r'^:([A-Za-z0-9_]+)\s*$',l)
        if m: labels[m.group(1).lower()]=i
    env={'MODE':'','__rc':0}
    out=[]; stack=[]; pc=0; args=['script']+list(argv); steps=0
    # (pc, args) call stack
    result={'exit':None,'pauses':0}
    def do(cmd, cur_args):
        nonlocal pc, args
        cmd=cmd.strip()
        if not cmd: return None
        if cmd.lower().startswith('rem') or cmd.startswith('::'): return None
        if cmd.startswith('@'): cmd=cmd[1:]
        low=cmd.lower()
        if low.startswith(('echo off','title','setlocal','cd ','cd/')) or low=='echo off': return None
        # if
        m=re.match(r'^if\s+(/i\s+)?(not\s+)?(.*)$',cmd,re.I)
        if m and low.startswith('if '):
            icase=bool(m.group(1)); neg=bool(m.group(2)); rest=m.group(3)
            cond=None
            mm=re.match(r'^errorlevel\s+(\d+)\s+(.*)$',rest,re.I)
            if mm: cond=env['__rc']>=int(mm.group(1)); body=mm.group(2)
            if cond is None:
                mm=re.match(r'^exist\s+(\S+)\s+(.*)$',rest,re.I)
                if mm:
                    p=expand(mm.group(1),env,cur_args).lower()
                    cond=(p in machine.exist) or (p=='package-lock.json' and machine.lock)
                    body=mm.group(2)
            if cond is None:
                mm=re.match(r'^"([^"]*)"==("[^"]*")\s+(.*)$',rest)
                if mm:
                    a=expand(mm.group(1),env,cur_args); b=expand(mm.group(2).strip('"'),env,cur_args)
                    if icase: a,b=a.lower(),b.lower()
                    cond=(a==b); body=mm.group(3)
            if cond is None: raise RuntimeError('cannot parse if: '+cmd)
            if neg: cond=not cond
            return do(body,cur_args) if cond else None
        if low.startswith('set '):
            m2=re.match(r'^set\s+"?([A-Za-z_]+)=([^"]*)"?\s*$',cmd,re.I)
            if m2: env[m2.group(1).upper()]=expand(m2.group(2),env,cur_args); return None
            raise RuntimeError('cannot parse set: '+cmd)
        if low.startswith('echo'):
            out.append(expand(cmd[4:].lstrip('. '),env,cur_args)); return None
        if low=='pause': result['pauses']+=1; return None
        if low=='shift': args=[args[0]]+args[2:]; return None
        if low.startswith('goto '):
            t=cmd.split(None,1)[1].strip().lstrip(':').lower()
            return ('goto',t)
        if low.startswith('call :'):
            parts=cmd[6:].split(None,1); lab=parts[0].lower()
            raw=parts[1] if len(parts)>1 else ''
            a=['call']+[x.strip('"') if False else x for x in re.findall(r'"[^"]*"|\S+',expand(raw,env,cur_args))]
            return ('call',lab,a)
        if low.startswith('call '):
            env['__rc']=machine.run(strip_redir(expand(cmd[5:],env,cur_args)),env); return None
        if low.startswith('for /f'):
            return None
        if low.startswith('endlocal'):
            m3=re.search(r'exit /b (\S+)',cmd,re.I); return ('exit',int(expand(m3.group(1),env,cur_args)))
        if low.startswith('exit /b'):
            return ('exit',int(expand(cmd.split()[-1],env,cur_args)))
        if low.startswith('start '):
            machine.log.append('START '+cmd); return None
        # external program
        env['__rc']=machine.run(strip_redir(expand(cmd,env,cur_args)),env)
        return None
    while pc < len(lines) and steps<max_steps:
        steps+=1
        line=lines[pc]; pc+=1
        if re.match(r'^:[A-Za-z0-9_]+\s*$',line): continue
        ctl=do(line,args)
        if not ctl: continue
        if ctl[0]=='goto':
            if ctl[1]=='eof':
                if stack: pc,args=stack.pop()
                else: break
            else:
                if ctl[1] not in labels: raise RuntimeError('goto to missing label '+ctl[1])
                pc=labels[ctl[1]]+1
        elif ctl[0]=='call':
            if ctl[1] not in labels: raise RuntimeError('call to missing label '+ctl[1])
            stack.append((pc,args)); args=ctl[2]; pc=labels[ctl[1]]+1
        elif ctl[0]=='exit':
            result['exit']=ctl[1]; break
    if steps>=max_steps: raise RuntimeError('possible infinite loop (stuck!)')
    return result['exit'], out, machine.log, result['pauses']
