import path from "node:path"

// The .NET Framework compiler parses forward slashes as option separators.
export function windowsMenuCommand(output: string) {
  const packaging = path.resolve(import.meta.dir, "../packaging/windows")
  const compiler = path.join(process.env.WINDIR ?? "C:/Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
  return [compiler, "/nologo", "/target:winexe", "/platform:anycpu", `/win32icon:${path.join(packaging, "StillOn.ico")}`,
    "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll", `/out:${output}`, path.join(packaging, "Menu.cs")]
}
