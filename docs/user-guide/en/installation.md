# Install StillOn and connect an agent

Do these steps on the computer that holds your project files. You can start with either provider and add the other later.

## Install the desktop app

1. Download the installer for your operating system and processor. On a Mac, **About This Mac** shows Apple silicon or Intel. On Windows, **Settings → System → About → System type** shows ARM64 or x64. [Official releases](https://github.com/bzbj/stillon/releases)
2. On macOS, open the DMG and copy StillOn to Applications. On Windows, run the EXE installer for your user account.
3. Launch StillOn. The launcher starts the background service and opens the workspace in your browser. If the tab is closed, reopen the app or visit the default local address on the host. [Open local StillOn](http://127.0.0.1:3210)

## Prerequisites

Open **Settings → Agent Engines** on the host. Pick Codex or [Claude Code](https://code.claude.com/docs/en/setup). One connected engine is enough.

- **Already using Codex** — Check the detected installation. If it shows Ready, continue with your account. Choose Configure to inspect or change the executable.
- **New Mac or Windows PC** — Select **Install Codex CLI → Install from npm**. StillOn downloads a pinned [Codex CLI](https://developers.openai.com/codex/cli/) package into its own data folder. You do not need Node.js, npm or the Codex desktop app. The optional third-party npmmirror download uses the same integrity check.
- **Only visiting from a restricted device** — If another computer is already linked, use [StillOn Connect](https://connect.stillon.cc/) in your browser.

For each provider, make sure your account has subscription usage remaining or API billing set up with available quota. StillOn uses that account when you send a message.

## Connect your provider

Choose **Sign in with ChatGPT** for Codex and complete the official browser flow. Return to StillOn to confirm Ready. The terminal remains available if the browser does not open or your version lacks the button.

For manual setup, open a terminal on the host using the same operating-system account that runs StillOn.

| Provider | Sign in | Check your connection |
| --- | --- | --- |
| Codex | Run `codex login` and complete sign-in. | Run `codex login status` to confirm you are signed in. |
| Claude Code | Run `claude` and follow the sign-in prompts. | Run `claude auth status` to confirm you are signed in. |

## Send the first message

After installation, open [http://127.0.0.1:3210](http://127.0.0.1:3210) in a browser on the host to chat with Codex or Claude Code. We recommend this lightweight web interface even when you’re working on the host itself. With StillOn running, the page opens in seconds and you can start chatting without launching the Codex or Claude Code app. Once you [set up remote access](remote-access.md), you can start a conversation at your desk and pick up the same thread in a browser on another device when you step away.

Open your project folder as a workspace, start a new conversation, and choose your provider before sending. Try this read-only request:

> List the top-level files in this workspace. Which one should I read first to understand the project?

A reply referring to your files confirms that the selected provider can work in this workspace. To check the other provider, start a second conversation and select it there. Each request uses the selected provider’s allowance.

If the workspace opens but the agent fails to reply, run the same provider in a terminal in the project folder. A missing command points to the CLI installation. A sign-in error points to the provider account. If the terminal works, check that StillOn is running as the same user and has access to the folder.

[Set up remote access](remote-access.md) · [Guide home](index.md)
