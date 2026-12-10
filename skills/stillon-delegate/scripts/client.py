"""Call one StillOn host using its owner's task grant (Python standard library)."""
import argparse
import json
import sys
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--config", type=Path, default=Path.home() / ".config/stillon/delegation.json")
commands = parser.add_subparsers(dest="action", required=True)
commands.add_parser("list")
commands.add_parser("try", help="Select a workspace and try a Codex task interactively")
submit = commands.add_parser("submit")
submit.add_argument("workspace")
submit.add_argument("text")
submit.add_argument("--request-id", type=uuid.UUID, required=True)
submit.add_argument("--provider", choices=["codex", "claude"])
status = commands.add_parser("get")
status.add_argument("task", type=uuid.UUID)
status.add_argument("--wait", action="store_true")
args = parser.parse_args()
config = json.loads(args.config.read_text())
base = config["endpoint"].rstrip("/")
target = urlsplit(base)
if target.scheme != "https" and not (target.scheme == "http" and target.hostname in ("127.0.0.1", "localhost", "::1")):
    parser.error("Use HTTPS or a loopback trial endpoint")
opener = build_opener(NoRedirect())


def call(path, body=None):
    headers = {"Authorization": "Bearer " + config["token"], "Content-Type": "application/json"}
    request = Request(base + path, headers=headers, data=json.dumps(body).encode() if body else None)
    try:
        with opener.open(request, timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        sys.exit(f"HTTP {error.code}: {error.read(1024).decode(errors='replace')}")
    except OSError as error:
        sys.exit(f"Connection interrupted: {error}. Retry using the same request ID.")


if args.action == "try":
    workspaces = call("/workspaces")
    for index, workspace in enumerate(workspaces, start=1):
        print(f"{index}. {workspace['title']}")
    choice = input("选择 workspace 编号：").strip()
    if not choice.isdecimal() or not 1 <= int(choice) <= len(workspaces):
        sys.exit("请选择列表中的编号")
    text = input("交给 Codex 的任务：").strip()
    if not text:
        sys.exit("未提交任务")
    request_id = str(uuid.uuid4())
    print("请求编号", request_id, flush=True)
    task = call("/tasks", {"workspaceId": workspaces[int(choice)-1]["id"], "requestId": request_id, "provider": "codex", "text": text})
    print("任务编号", task["taskId"], flush=True)
    while True:
        result = call("/tasks/" + task["taskId"])
        if result["state"] != "running":
            break
        time.sleep(4)
elif args.action == "list":
    result = call("/workspaces")
elif args.action == "submit":
    data = {"workspaceId": args.workspace, "text": args.text, "requestId": str(args.request_id)}
    if args.provider:
        data["provider"] = args.provider
    result = call("/tasks", data)
else:
    while True:
        result = call("/tasks/" + str(args.task))
        if not args.wait or result["state"] != "running":
            break
        time.sleep(4)
print(json.dumps(result, ensure_ascii=False, indent=2))
