import { createRoot } from "react-dom/client"
import { ChatInput } from "../../../src/client/components/chat-ui/ChatInput"
import { PROVIDERS } from "../../../src/shared/types"
import "../../../src/index.css"

const commands: string[] = []
Object.assign(window, { commands })
createRoot(document.getElementById("root")!).render(
  <ChatInput chatId="active" projectId="project" activeProvider="codex" codexTransport="app-server"
    disabled={false} availableProviders={PROVIDERS} canCancel
    onSubmit={async (value, options) => { commands.push((options.steer ? "steer " : "queue ") + value) }}
    onCancel={() => commands.push("stop")} />,
)
