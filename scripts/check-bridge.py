"""Exercise the packaged desktop entrypoint against an isolated v0.8.7 controller."""
import json, os, signal, socket, subprocess, tempfile, time, urllib.request
from pathlib import Path

assert os.getenv("CI") == "true"
win = os.name == "nt"
payload = Path("dist/desktop/payload").resolve()
bun = payload / "runtime" / ("bun.exe" if win else "bun")
old = Path("test-artifacts/old").resolve()
controller = old.parent / "controller.js"
home = Path(tempfile.mkdtemp()).resolve()
local = home / "AppData/Local"
env = {k:v for k,v in os.environ.items() if k in ("PATH","SystemRoot","SYSTEMROOT","WINDIR","TEMP","TMP","TMPDIR","PATHEXT","COMSPEC")}
env.update(HOME=str(home), USERPROFILE=str(home), LOCALAPPDATA=str(local), STILLON_RUNTIME_PROFILE="prod")
root = (local if win else home / "Library/Application Support") / "StillOn/ManagedUpdates"
root.mkdir(parents=True)
def write(key, data):
    (root / (key+".json")).write_text(json.dumps(data))
with socket.socket() as sock:
    sock.bind(("127.0.0.1",0))
    port = sock.getsockname()[1]
launch = dict(homeDirectory=str(home), workingDirectory=str(old), executable=str(bun),
              args=[str(old/"bin/stillon"),"--no-open","--strict-port","--host","127.0.0.1","--port",str(port)],
              pathEnvironment=os.environ["PATH"])
write("deployment",dict(schema=1,platform="win32" if win else "darwin",architecture="x64",port=port,
      root=str(root), dataRoot=str(home/".stillon"),controller=str(controller),launch=launch))
write("control",dict(runtime=str(old), paused=False))
write("desktop",dict(schema=1,runtime=str(old),phase="installed"))
child = subprocess.Popen([bun,"--no-env-file",controller,"serve",root],env=env,start_new_session=not win)
def version():
    return json.load(urllib.request.urlopen("http://127.0.0.1:%s/health"%port,timeout=3))["version"]
try:
    for _ in range(100):
        try:
            current = version()
            break
        except OSError:
            time.sleep(.3)
    else:
        raise RuntimeError("Old service startup failed")
    assert current == "0.8.7", current
    log = home / ".stillon/data/transcripts/fixture.jsonl"
    log.parent.mkdir(exist_ok=True, parents=True)
    log.write_text('{"test":"hello"}\n')
    for _ in range(2):
        subprocess.run([bun,"--no-env-file","bin/desktop","--no-open","--update"],cwd=payload,env=env,check=True,timeout=240)
        assert version() == "0.8.10.2"
        assert log.read_text() == '{"test":"hello"}\n'
    state = json.loads((root/"state.json").read_text())
    assert state["phase"] == "succeeded" and state["backupReady"]
    assert json.loads((root/"deployment.json").read_text())["launch"] == launch
    print("PASS managed 0.8.7 -> 0.8.10.2, service configuration, backup, transcript and repeat")
finally:
    if win:
        subprocess.run(["taskkill","/pid",str(child.pid),"/t","/f"])
    else:
        os.killpg(child.pid,signal.SIGTERM)
    child.wait(timeout=15)
