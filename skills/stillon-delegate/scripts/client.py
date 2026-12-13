"""Call one StillOn host using its owner's task grant (Python standard library)."""
import argparse
import json
import sys
import os
import secrets
import shutil
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit, urlencode
from urllib.request import ProxyHandler, HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


parser = argparse.ArgumentParser(description=__doc__)
targets = parser.add_mutually_exclusive_group()
targets.add_argument("--local", action="store_true")
targets.add_argument("--config", type=Path, default=Path.home() / ".config/stillon/delegation.json")
commands = parser.add_subparsers(dest="action", required=True)
commands.add_parser("list")
commands.add_parser("init-local")
commands.add_parser("allow-conversations")
commands.add_parser("deny-conversations")
files = commands.add_parser("files")
files.add_argument("workspace")
view = files.add_mutually_exclusive_group()
view.add_argument("--path", default="")
view.add_argument("--outputs", action="store_true")
download = commands.add_parser("download")
download.add_argument("workspace")
download.add_argument("ref")
download.add_argument("destination", type=Path)
commands.add_parser("try", help="Select a workspace and try a Codex task interactively")
history = commands.add_parser("history")
history.add_argument("workspace")
history.add_argument("--before", type=uuid.UUID)
history.add_argument("--limit", type=int, choices=range(1, 11), default=5)
submit = commands.add_parser("submit")
selector = submit.add_mutually_exclusive_group()
selector.add_argument("--continue-task-id", type=uuid.UUID)
selector.add_argument("--conversation-id")
for action in ("conversations", "messages", "cancel", "answer"):
    command = commands.add_parser(action)
    command.add_argument("workspace")
    if action != "conversations":
        command.add_argument("conversation")
    if action == "messages":
        command.add_argument("--before")
    if action in ("cancel", "answer"):
        command.add_argument("--operation-id", required=True)
    if action == "cancel":
        command.add_argument("run")
    if action == "answer":
        command.add_argument("message")
        command.add_argument("values", nargs="+")
submit.add_argument("workspace")
submit.add_argument("text")
submit.add_argument("--request-id", type=uuid.UUID, required=True)
submit.add_argument("--provider", choices=["codex", "claude"])
status = commands.add_parser("get")
status.add_argument("task", type=uuid.UUID)
status.add_argument("--wait", action="store_true")
args = parser.parse_args()
local_key = Path.home() / ".stillon/data/agent-token"
if args.action == "init-local":
    if not local_key.parent.is_dir() or local_key.exists():
        sys.exit("Start StillOn first. An existing grant must be revoked before replacement.")
    with os.fdopen(os.open(local_key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
        output.write(secrets.token_urlsafe(32))
    print("Local agent access enabled. Remove the agent-token file to revoke access.")
    sys.exit(0)
if args.action in ("allow-conversations", "deny-conversations"):
    if not args.local:
        parser.error("Use --local for local conversation access")
    marker = local_key.with_name("agent-token.conversations")
    if args.action == "deny-conversations":
        marker.unlink(missing_ok=True)
    else:
        import hashlib
        fingerprint = hashlib.sha256(local_key.read_text().strip().encode()).hexdigest()
        with os.fdopen(os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as output:
            output.write(fingerprint)
    sys.exit(0)
config = ({"endpoint": "http://127.0.0.1:3210/api/agent/v1", "token": local_key.read_text().strip()}
          if args.local else json.loads(args.config.read_text()))
base = config["endpoint"].rstrip("/")
target = urlsplit(base)
if target.scheme != "https" and not (target.scheme == "http" and target.hostname in ("127.0.0.1", "localhost", "::1")):
    parser.error("Use HTTPS or a loopback trial endpoint")
loopback = target.hostname in ("127.0.0.1", "localhost", "::1")
opener = build_opener(ProxyHandler({}), NoRedirect()) if loopback else build_opener(NoRedirect())


def call(path, body=None, destination=None):
    headers = {"Authorization": "Bearer " + config["token"], "Content-Type": "application/json"}
    if body and loopback:
        headers["Origin"] = target.scheme + "://" + target.netloc
    request = Request(base + path, headers=headers, data=json.dumps(body).encode() if body else None)
    try:
        with opener.open(request, timeout=30) as response:
            if destination is None:
                return json.load(response)
            if response.headers.get_content_disposition() != "attachment":
                sys.exit("Expected an attachment. No file was saved.")
            with destination.open("xb") as output:
                try:
                    shutil.copyfileobj(response, output)
                    size = output.tell()
                    if size != int(response.headers.get("Content-Length", size)):
                        raise OSError("Incomplete download")
                except BaseException:
                    destination.unlink(missing_ok=True)
                    raise
            return {"path": str(destination), "bytes": size}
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
elif args.action == "files":
    query = {"workspaceId": args.workspace, "path": args.path}
    if args.outputs:
        query["view"] = "outputs"
    result = call("/files?" + urlencode(query))
elif args.action == "download":
    query = {"workspaceId": args.workspace, "fileRef": args.ref}
    result = call("/download?" + urlencode(query), destination=args.destination)
elif args.action in ("conversations", "messages"):
    params = {"workspaceId": args.workspace}
    if args.action == "messages":
        params["conversationId"] = args.conversation
        if args.before:
            params["before"] = args.before
    result = call("/" + args.action + "?" + urlencode(params))
elif args.action in ("cancel", "answer"):
    data = {"workspaceId": args.workspace, "conversationId": args.conversation, "operationId": args.operation_id}
    if args.action == "cancel":
        data["runId"] = args.run
    else:
        data.update(messageId=args.message, values=args.values)
    result = call("/control", data)
elif args.action == "history":
    params = {"workspaceId": args.workspace, "limit": args.limit}
    if args.before:
        params["before"] = str(args.before)
    result = call("/tasks?" + urlencode(params))
elif args.action == "submit":
    data = {"workspaceId": args.workspace, "text": args.text, "requestId": str(args.request_id)}
    if args.conversation_id is not None:
        data["conversationId"] = args.conversation_id
    if args.continue_task_id:
        data["continueTaskId"] = str(args.continue_task_id)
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
