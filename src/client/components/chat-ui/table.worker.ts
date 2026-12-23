import { parseTable } from "./tableData"

self.onmessage = ({ data }) => {
  try {
    self.postMessage(parseTable(data.bytes, data.kind, data.encoding))
  } catch {
    self.postMessage(null)
  }
}
