// Manual preview branch only. The receiving process keeps the private part in memory.
import { createCipheriv, createHash, publicEncrypt, randomBytes } from "node:crypto"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const folder = "dist/desktop/release"
const installers = readdirSync(folder).filter(name => name.endsWith(".dmg") || name.endsWith("-setup.exe"))
if (installers.length !== 1) throw new Error("Expected one native installer")
const name = installers[0]
const bytes = readFileSync(join(folder, name))
const sha256 = createHash("sha256").update(bytes).digest("hex")
const key = randomBytes(32)
const iv = randomBytes(12)
const wrapped = publicEncrypt({ key: Buffer.from(process.env.PREVIEW_RECIPIENT, "base64"),
  type: "spki", format: "der", oaepHash: "sha256" }, key)
const cipher = createCipheriv("aes-256-gcm", key, iv)
const header = Buffer.from(JSON.stringify({ name, sha256, revision: process.env.GITHUB_SHA,
  wrapped: wrapped.toString("base64"), iv: iv.toString("base64") }) + "\n")
cipher.setAAD(header)
const payload = Buffer.concat([header, cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
writeFileSync(join(folder, name + ".sealed"), payload, { flag: "wx" })
console.log(sha256, name)
