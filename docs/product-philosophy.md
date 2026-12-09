# StillOn product philosophy

## Open instantly (秒开)

Someone with a modest computer should be able to open a browser tab and get
back to work while the Codex desktop app would still be starting. Make the
local WebUI easy to reach directly. Aim for that same experience when someone
opens their workspace through Connect in a phone or desktop browser.

With the host service already running, start the clock at browser navigation
and mark the first frame showing a real workspace name. Aim for about 100 ms
locally. For an already signed-in Connect user on a good network, the first
target is 1,500 ms or less. The longer-term goal is under 1,000 ms. Record
network type and round-trip latency alongside repeated measurements so a
change in network conditions is visible in the comparison.

When opening a conversation, also measure when the user can read it and type
a reply. A painted shell or a spinner still
leaves the user waiting. For changes on the opening path, compare cold and
repeat visits before and after, locally on modest hardware and remotely on a
phone over a recorded network connection with an existing login. Record the
bytes needed before the workspace is usable and check memory use when a change
adds background work. Load optional tools and older history when needed. A
feature used by a few people should cost everyone else little or nothing at
startup.

## Workspace as an Agent

Design the workspace around the agent's job. Give it a folder containing the
brief, source material, working methods, decisions, current state and outputs
needed to carry that job forward. A person should be able to follow the work
in the WebUI conversation, then open the folder on their own computer to
inspect the actual result.

Think of handing a finance role to a new colleague. Access to Kingdee gets
them into the accounting software. To reconcile an invoice, they also need
the relevant ledger backup, invoice PDFs, reconciliation method and a note of
which entries still need checking. Put those materials and the finished
reconciliation together. Document how to restore the ledger and obtain
authorized access to any external tools.

Use the same handoff test for an AI colleague. If the owner copies or archives
the folder for another machine, invites a collaborator, or switches from Codex
to Claude Code, can the newcomer find what happened, verify the output and
take the next step? Keep durable project context in the folder whenever
practical. Record external dependencies there and provision credentials
separately.

When proposing a feature, name the task it helps someone finish. If it adds
startup work, show the cost. If it introduces project state, explain how a
person can inspect it and how the next agent can take it over. Narrow or defer
features whose benefit does not justify that cost.
