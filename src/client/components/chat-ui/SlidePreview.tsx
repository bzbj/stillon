/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from "react"
import engine from "@aiden0z/pptx-renderer/browser?raw"

// Run the browser build in an opaque-origin frame. The package never sees the
// workspace DOM or credentials. Only the trusted parent can supply its module.
const frameHtml = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-BOOTSTRAP' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; base-uri 'none'; form-action 'none'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}#slide{position:absolute!important;top:0;left:0;transform-origin:top left;overflow:hidden}</style>
<div id="slide" inert></div>
<script nonce="BOOTSTRAP">
addEventListener('message',async function init(event){
  if(event.source!==parent || !event.ports[0])return
  removeEventListener('message',init)
  const port=event.ports[0], slide=document.getElementById('slide')
  const fail=()=>port.postMessage({error:true})
  try{
    const url=URL.createObjectURL(new Blob([event.data.engine],{type:'text/javascript'}))
    const {PptxViewer,RECOMMENDED_ZIP_LIMITS}=await import(url)
    URL.revokeObjectURL(url)
    const viewer=await PptxViewer.open(event.data.bytes,slide,{
      renderMode:'slide',fitMode:'none',externalMedia:'block',zipLimits:RECOMMENDED_ZIP_LIMITS
    })
    const {width,height}=viewer.presentationData
    slide.style.width=width+'px'
    slide.style.height=height+'px'
    const resize=()=>slide.style.transform='scale('+Math.min(innerWidth/width,innerHeight/height)+')'
    addEventListener('resize',resize)
    resize()
    port.onmessage=async ({data:page})=>{
      try{
        await viewer.renderSlide(page)
        port.postMessage({page})
      }catch{fail()}
    }
    port.postMessage({page:0,count:viewer.slideCount,width,height})
  }catch{fail()}
})
</script>`

export default function SlidePreview({ data, zoom }: { data: Uint8Array; zoom: number }) {
  const html = useMemo(
    () =>
      frameHtml.replaceAll(
        "BOOTSTRAP",
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, "0")).join(""),
      ),
    [],
  )
  const frame = useRef<HTMLIFrameElement>(null)
  const port = useRef<MessagePort | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ count: 0, ratio: 16 / 9 })
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!loading) return
    const timer = setTimeout(() => setFailed(true), 30000)
    return () => clearTimeout(timer)
  }, [loading])
  useEffect(() => () => port.current?.close(), [])
  function start() {
    if (port.current) {
      setFailed(true)
      return
    }
    const { port1, port2 } = new MessageChannel()
    port.current = port1
    port1.onmessage = ({ data: message }) => {
      if (message.error || !Number.isInteger(message.page)) {
        setFailed(true)
        return
      }
      if (message.count !== undefined) {
        const ratio = message.width / message.height
        if (!Number.isSafeInteger(message.count) || message.count < 1 || !(ratio > 0.02 && ratio < 50)) {
          setFailed(true)
          return
        }
        setSize({ count: message.count, ratio })
      }
      setPage(message.page)
      setLoading(false)
    }
    const bytes = data.slice().buffer
    frame.current!.contentWindow!.postMessage({ engine, bytes }, "*", [port2, bytes])
  }
  function move(next: number) {
    if (loading || next < 0 || next >= size.count) return
    setLoading(true)
    port.current?.postMessage(next)
  }
  if (failed)
    return (
      <p role="alert" className="p-5 text-sm">
        无法呈现幻灯片，请从文件菜单打开或下载原件。
      </p>
    )
  return (
    <div ref={root} data-office-preview="pptx" className="flex h-full flex-col bg-background">
      <div className="flex items-center justify-center gap-4 border-b p-2 text-sm">
        <button disabled={loading || !page} className="disabled:opacity-40" onClick={() => move(page - 1)}>
          上一页
        </button>
        <span role="status" className="tabular-nums">
          {loading ? "加载中…" : page + 1 + " / " + size.count}
        </span>
        <button
          disabled={loading || page + 1 >= size.count}
          className="disabled:opacity-40"
          onClick={() => move(page + 1)}
        >
          下一页
        </button>
        {document.fullscreenEnabled && (
          <button
            onClick={() =>
              void (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())
            }
          >
            切换全屏
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-slate-100 p-2" style={{ containerType: "size" }}>
        <iframe
          title="PowerPoint slide"
          ref={frame}
          sandbox="allow-scripts"
          srcDoc={html}
          onLoad={start}
          className="pointer-events-none mx-auto block border-0 bg-white shadow-sm"
          tabIndex={-1}
          style={{
            width: "min(" + zoom * 100 + "cqw," + zoom * 100 * size.ratio + "cqh)",
            aspectRatio: size.ratio,
            visibility: size.count ? "visible" : "hidden",
          }}
        />
      </div>
    </div>
  )
}
