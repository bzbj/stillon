# Connect StillOn to your messaging app

Use a private chat with your bot to send a message to one StillOn conversation and receive the agent’s reply in the same chat. You’ll need an online [Connect host](remote-access.md) and a bot or automation in your messaging app that can receive messages, make HTTPS requests, and post replies.

## Choose the StillOn conversation

1. Sign in to [Conversation connections](https://connect.stillon.cc/conversation-links) with the email linked to your host.
2. Select your computer and workspace. Choose an existing conversation to keep its history, or create one for the bot.
3. Name the connection, then copy its API URL and save its key in your bot’s secret store. The key grants access to that conversation. Keep it out of chat messages.

## Set up the bot’s message flow

In your bot or automation, choose the private chat that should reach this conversation. Configure the following actions. Use the API URL from the previous step as the base URL and include the header `Authorization: Bearer <key>` on each StillOn request.

| When | Action |
| --- | --- |
| You send the bot a message | Send a `POST /messages` request. For example, the JSON body for one message is `{"sourceId":"chat-42-msg-17","text":"What did we decide last time?"}`. Map the incoming message’s unique ID to `sourceId` and its text to `text`. |
| StillOn accepts the request | Poll `GET /messages` for the new assistant reply following your message. The send receipt confirms delivery to StillOn. The agent’s answer appears in conversation history. |
| The reply appears | Post its text back to the originating private chat. Track which reply you delivered so the next poll skips it. |

If a send times out, retry with the same source ID and text. Give each new message its own ID.

## Check both directions

Send “Remember the word apricot for this test. Reply when ready.” in the private chat. After the reply arrives, ask “Which word did I give you?” Open the selected conversation in StillOn and check that both turns appear there. This checks that your bot returns replies and keeps follow-ups in the same conversation.

If your message appears in StillOn but the reply never reaches the chat, check the bot’s history-reading and reply-posting steps. If StillOn returns HTTP 401, check the key. Keys expire after 30 days. Create a new connection and update the bot’s secret when needed. To disconnect the bot, revoke its connection in the Connect portal.

[Guide home](index.md)
