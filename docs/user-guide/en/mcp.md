# Connect an MCP client to StillOn

Use a compatible assistant such as Codex or Claude Code to find a conversation on your StillOn computer, read its latest reply, or send a follow-up. First [set up remote access](remote-access.md) and confirm you can open the workspace through Connect. Keep the host awake and online.

## Add StillOn to your client

For a client with a custom MCP connector form, enter **StillOn** as the name and `https://connect.stillon.cc/mcp` as the server URL. Choose **Streamable HTTP** and **OAuth** if prompted. For a command-line client, run the matching commands on the computer where you use that client.

**Codex**

~~~sh
codex mcp add stillon --url https://connect.stillon.cc/mcp
codex mcp login stillon
~~~

**Claude Code**

~~~sh
claude mcp add --transport http stillon https://connect.stillon.cc/mcp
~~~

Open Claude Code in the same project, enter `/mcp`, select **stillon**, and authenticate.

## Authorize access

Follow the client’s sign-in link. Use the email linked to your StillOn host, review the computers, workspaces, and permissions shown, then approve the access you want this client to have. Read access is enough for the first example.

## Try it in your assistant

> Use StillOn to list the conversations in my workspace. Show their titles and wait for me to choose one.

Choose a title, then ask:

> Read the latest reply in that StillOn conversation and summarize it here.

Compare the result with the same conversation in the StillOn browser workspace. To continue a task with a client that has write access, ask it to send a specific follow-up to that conversation. The host’s agent will process the message using its provider account.

If the client asks you to sign in, finish OAuth in the client. If your workspace is missing, check which account and workspace you authorized and confirm the computer is online in Connect.

[Connect StillOn to your messaging app](messaging-app.md) · [Guide home](index.md)
