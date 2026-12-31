"""Create a standalone, credential-free Windows folder archive and verify extracted startup."""
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
from hashlib import sha256
import json,sys,os,re,subprocess,tempfile,platform
from urllib.parse import unquote
root=Path(__file__).resolve().parents[1]
name='Sales-A2UI-Repaired'
target=root/'交付'/(name+'.zip')
def group(dirname,s):
    return [(dirname+'/'+x).lstrip('/') for x in s.split()]
entries=group('',"""README.md start.cmd Sales-A2UI.html server.mjs layout.mjs THIRD-PARTY.txt
 .env.example .gitignore package.json package-lock.json data/sales.csv""")
entries+=group('src',"""app.jsx bridge.mjs catalog.json deep-audio.mjs deep-request.mjs deep-transport.mjs link.mjs
 modelbest-audio.mjs modelbest-button.jsx modelbest.mjs opus.mjs providers.mjs sales-template.json sales.mjs
 ui.css view.jsx ws.cjs""")
entries+=group('tools','build.mjs speech-fixtures.ps1 audit.mjs package.py')
entries+=group('tests','api.mjs browser.mjs duplex.mjs fault-browser.mjs modelbest.mjs quality.mjs reliability.mjs source.mjs template.mjs trials.mjs')
entries+=group('checks','fault-browser.json results.json')
entries+=group('evidence','verify.py figure.py render.mjs 验收记录.md historical-connections.csv historical-connections.json')
entries+=group('evidence/synthetic','month.wav last7.wav')
entries+=group('evidence/minicpm','latency.png summary.json trial01.jsonl trials.csv')
entries+=group('evidence/results',"""compare01.jsonl compare02.jsonl early01.jsonl final01.jsonl final02.jsonl fused01.jsonl quality01.jsonl
 rescue01.jsonl rescue02.jsonl dry02.jsonl dry03.jsonl localcombo01.jsonl
 compare.svg compare.png final01-ui.png summary.json trials.csv""")
entries=sorted(entries)
assert __debug__ and len(entries)==len(set(entries))
def read_files():
    for rel in entries:
        p=root/rel
        assert p.is_file() and not p.is_symlink() and p.resolve()==p
        assert not set(p.parts)&{'.env','node_modules','.git','.workflow-v35'}
        if p.suffix=='.md':
            for ref in re.findall(r'\]\(([^)]+)\)',p.read_text(encoding='utf8')):
                if ref.startswith(('http://','https://','#')):continue
                dest=(p.parent/unquote(ref.split('#')[0])).resolve()
                assert dest.relative_to(root).as_posix() in entries,ref
    subprocess.run(['node','tools/audit.mjs','--workspace-config'],cwd=root,input=json.dumps(entries).encode(),check=True)
def verify():
    read_files()
    with ZipFile(target) as z:
        assert z.namelist()==[name+'/'+s for s in entries] and z.testzip() is None
        for e in entries:assert z.read(name+'/'+e)==(root/e).read_bytes()
    print('ZIP contents, CRC, relative links and key scan OK.',len(entries),'files.',sha256(target.read_bytes()).hexdigest())
def build():
    read_files()
    target.parent.mkdir(exist_ok=True)
    assert target.parent.resolve()==root/'交付' and not target.is_symlink()
    data=target.with_suffix('.partial')
    assert not data.exists()
    with ZipFile(data,'x',compression=ZIP_DEFLATED,compresslevel=9) as z:
        for e in entries:
            info=ZipInfo(name+'/'+e,(2026,12,30,0,0,0))
            info.create_system=0
            info.external_attr=32
            z.writestr(info,(root/e).read_bytes(),compress_type=ZIP_DEFLATED,compresslevel=9)
    with ZipFile(data) as z:assert z.testzip() is None
    os.replace(data,target)
def launch():
    assert platform.system()=='Windows'
    with tempfile.TemporaryDirectory(prefix='a2ui-release-check-') as tmp:
        folder=Path(tmp).resolve()
        assert folder.parent==Path(tempfile.gettempdir()).resolve() and folder.name.startswith('a2ui-release-check-')
        with ZipFile(target) as z:
            for e in entries:
                dest=folder/name/e
                assert dest.resolve().is_relative_to(folder/name)
                dest.parent.mkdir(exist_ok=True,parents=True)
                dest.write_bytes(z.read(name+'/'+e))
        dst=folder/name
        assert not (dst/'.env').exists() and not (dst/'node_modules').exists() and not (folder/'tools').exists()
        env=os.environ.copy()
        env.pop('NODE_PATH',None)
        p=subprocess.run(['cmd.exe','/d','/c','start.cmd','--check'],cwd=dst,stdin=subprocess.DEVNULL,
            env=env,timeout=20,check=True,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        line=next(r for r in p.stdout.decode('utf8','replace').splitlines() if r.startswith('Local check OK'))
        settings=json.loads(line[line.index('{'):])
        assert not any(settings[k] for k in ['model','asr','modelbest','deepseek','deepAudio','hedge','earlyVoice'])
        p=subprocess.run([sys.executable,'-B','-X','utf8','evidence/verify.py'],cwd=dst,timeout=20,check=True,capture_output=True)
        assert b'Checked source cents' in p.stdout
        print('Extracted Windows startup, CSV and evidence OK without .env and node_modules.')
if __name__=='__main__':
    assert all(x in ['--write','--launch'] for x in sys.argv[1:])
    if '--write' in sys.argv:build()
    verify()
    if '--launch' in sys.argv:launch()
