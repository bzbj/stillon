---
name: stillon-delegate
description: Delegate work to an authorized StillOn computer, list its workspaces, and retrieve the result of a specific delegated task.
---

Inside a StillOn owner conversation use the built-in workspace tools or its supplied shell bridge first. No setup is needed. For an external caller use the bundled Python client. Its default private config is ~/.config/stillon/delegation.json. For a different authorized computer, supply --config PATH before the command. If missing, ask the owner to select the computer in Connect → Agent access and save its endpoint and token locally as JSON. The endpoint ends in /api/agent/v1.

1. Run python3 scripts/client.py list from this skill directory. Match the user's selected workspace by its display name and ID. Ask if the target is ambiguous.
2. Generate and retain a UUID for the request together with the exact instruction, target and provider in the originating task. Run python3 scripts/client.py submit WORKSPACE_ID "instruction" --request-id UUID. Optionally specify --provider codex or --provider claude. Retry a lost response with the same UUID and payload.
3. Keep the returned taskId. Use python3 scripts/client.py get TASK_ID --wait to recover the final status and text. If input is required, use the returned conversation link to let the owner respond. Distinguish execution failures and temporary connection failures. Update the originating work with the result and location of any deliverable.

For the local computer use --local before each command. Never switch endpoints after a failure. If local access is disabled, the owner can run the init-local command described in docs/agent-api.md.

Use files WORKSPACE_ID [--path RELATIVE_DIRECTORY] or files WORKSPACE_ID --outputs. Identify the intended file from the task reply and listing. Recent files can belong to another task. Use download WORKSPACE_ID FILE_REF DESTINATION with a new destination, and verify the result. References expire and must be refreshed at the same endpoint.
