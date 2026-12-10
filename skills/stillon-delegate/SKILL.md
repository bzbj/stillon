---
name: stillon-delegate
description: Delegate work to an authorized StillOn computer, list its workspaces, and retrieve the result of a specific delegated task.
---

Use the bundled Python client. Its default private config is ~/.config/stillon/delegation.json. For a different authorized computer, supply --config PATH before the command. If missing, ask the owner to select the computer in Connect → Agent access and save its endpoint and token locally as JSON. The endpoint ends in /api/agent/v1.

1. Run python3 scripts/client.py list from this skill directory. Match the user's selected workspace by its display name and ID. Ask if the target is ambiguous.
2. Generate and retain a UUID for the request together with the exact instruction, target and provider in the originating task. Run python3 scripts/client.py submit WORKSPACE_ID "instruction" --request-id UUID. Optionally specify --provider codex or --provider claude. Retry a lost response with the same UUID and payload.
3. Keep the returned taskId. Use python3 scripts/client.py get TASK_ID --wait to recover the final status and text. If input is required, use the returned conversation link to let the owner respond. Distinguish execution failures and temporary connection failures. Update the originating work with the result and location of any deliverable.

For files, use an existing authorized delivery path and verify the received version. For recurrent directory transfers check peer reachability, rsync on both sides, SSH authorization and the destination's write access. Explain missing prerequisites before installing or changing configuration. Preview a one-way sync of the selected output directory, preserve the recipient's edits separately, and start downstream work after verifying the transfer. A conversation URL or remote filesystem path alone does not deliver a local file.
