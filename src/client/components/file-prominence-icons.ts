import { AppWindow, FileSpreadsheet, FileText, Presentation } from "lucide-react"
import { artifactKind, classifyFileProminence } from "../../shared/file-prominence"
import { getFileIcon } from "./file-icons"

const artifactAppearance = {
  web: { icon: AppWindow, iconClass: "text-sky-600 dark:text-sky-400" },
  word: { icon: FileText, iconClass: "text-blue-600 dark:text-blue-400" },
  excel: { icon: FileSpreadsheet, iconClass: "text-emerald-600 dark:text-emerald-400" },
  slides: { icon: Presentation, iconClass: "text-orange-600 dark:text-orange-400" },
  pdf: { icon: FileText, iconClass: "text-red-600 dark:text-red-400" },
}

export function getTreeFileAppearance(name: string) {
  const tier = classifyFileProminence(name)
  const kind = artifactKind(name)
  if (kind) return { tier, ...artifactAppearance[kind], labelClass: "font-medium text-foreground" }
  return {
    tier,
    icon: getFileIcon(name),
    iconClass: tier === "developer" ? "text-muted-foreground/70"
      : /\.md$/i.test(name) ? "text-amber-700/75 dark:text-amber-300/75" : "text-muted-foreground",
    labelClass: tier === "developer" ? "text-muted-foreground" : "text-foreground/85",
  }
}
