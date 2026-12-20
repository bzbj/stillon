import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import type { ProcessedTextMessage } from "./types"
import { createMarkdownComponents, localFileMarkdownUrlTransform } from "./shared"

interface Props {
  remote?:boolean
  message: ProcessedTextMessage
}

export function TextMessage({ message, remote }: Props) {
  return (
    // <VerticalLineContainer className="w-full">
      <div className="text-pretty prose prose-sm dark:prose-invert px-0.5 w-full max-w-full space-y-4">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={remote ? { ...createMarkdownComponents(), a:({children})=><span>{children}</span>, img:({alt})=><span>{alt}</span> } : createMarkdownComponents()}
          urlTransform={localFileMarkdownUrlTransform}
        >
          {message.text}
        </Markdown>
      </div>
    // </VerticalLineContainer>
  )
}
