import Cocoa
import ServiceManagement

final class Review: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x:0,y:0,width:536,height:475),
                          styleMask:[.titled,.closable,.miniaturizable], backing:.buffered,defer:false)
    let stage = NSTextField(wrappingLabelWithString:"准备启动")
    let clock = NSTextField(labelWithString:"")
    let progress = NSProgressIndicator()
    let launch = NSButton(title:"打开 StillOn",target:nil,action:nil)
    let retry = NSButton(title:"重试",target:nil,action:nil)
    let login = NSButton(checkboxWithTitle:"登录 Mac 时启动测试版",target:nil,action:nil)
    var checks:[NSButton] = []
    var child:Process?
    var input:Pipe?
    var start = Date()
    let profile = NSTextField(labelWithString:"正在检查已有安装…")
    var action = ""
    var ready = false
    var failed = false
    let address = "http://127.0.0.1:32789"
    let names = ["Desktop","Documents","Downloads"]
    let titles = ["桌面","文稿","下载"]
    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "StillOn · private review"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let view = window.contentView!
        func place(_ item:NSView, _ x:Int, _ y:Int, _ w:Int, _ h:Int) {
            item.frame = NSRect(x:x,y:475-y-h,width:w,height:h)
            view.addSubview(item)
        }
        let title = NSTextField(labelWithString:"本机安装检查")
        title.font = .systemFont(ofSize:23,weight:.semibold)
        place(title,28,24,300,32)
        place(clock,350,31,170,24)
        stage.font = .systemFont(ofSize:15,weight:.medium)
        place(stage,28,66,480,48)
        progress.isIndeterminate = true
        place(progress,28,117,480,14)
        let hint = profile
        hint.textColor = .secondaryLabelColor
        place(hint,28,141,480,22)
        let heading = NSTextField(labelWithString:"常用目录访问检查（可选）")
        heading.font = .boldSystemFont(ofSize:14)
        place(heading,28,186,440,23)
        place(NSTextField(labelWithString:"点击后系统可能逐项询问。仅读取目录，不打开文件。"),28,213,486,22)
        for i in names.indices {
            let button = NSButton(title:titles[i]+" · 未检查",target:self,action:#selector(check(_:)))
            button.tag = i
            checks.append(button)
            place(button,24+164*i,242,160,34)
        }
        let settings = NSButton(title:"文件与文件夹设置…",target:self,action:#selector(privacy))
        place(settings,23,282,184,32)
        login.target = self
        login.action = #selector(changeLogin)
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        place(login,28,329,338,23)
        let url = NSTextField(labelWithString:address)
        url.isSelectable = true
        place(url,28,367,450,23)
        place(NSTextField(labelWithString:"退出测试版会停止本地服务。"),28,414,222,25)
        launch.target = self
        launch.action = #selector(openBrowser)
        launch.keyEquivalent = "\r"
        retry.target = self
        retry.action = #selector(begin)
        place(retry,280,408,80,36)
        place(launch,365,408,146,36)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        Timer.scheduledTimer(withTimeInterval:1,repeats:true) { _ in
            if !self.ready && !self.failed {
                let n = Int(Date().timeIntervalSince(self.start))
                self.clock.stringValue = "已等待 \(n) 秒"
                if n >= 60 { self.clock.stringValue += " · 可退出重试" }
            }
        }
        begin()
    }
    @objc func changeLogin() {
        do {
            if login.state == .on { try SMAppService.mainApp.register() }
            else { try SMAppService.mainApp.unregister() }
            if SMAppService.mainApp.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
        } catch { NSAlert(error:error).runModal() }
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }
    @objc func check(_ sender:NSButton) {
        sender.isEnabled = false
        sender.title = titles[sender.tag]+" · 检查中"
        do { try input?.fileHandleForWriting.write(contentsOf: Data((names[sender.tag]+"\n").utf8)) }
        catch { sender.title = "请重新启动" }
    }
    @objc func privacy() { NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders")!) }
    @objc func openBrowser() {
        if ready && !NSWorkspace.shared.open(URL(string:address)!) {
            stage.stringValue = "服务已就绪，请复制下方地址到浏览器。"
        }
    }
    func applicationShouldHandleReopen(_ sender:NSApplication, hasVisibleWindows flag:Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        if ready { openBrowser() }
        return true
    }
    func show(_ line:String) {
        if line.hasPrefix("PROFILE ") { profile.stringValue = String(line.dropFirst(8)); return }
        if line.hasPrefix("ACTION ") { action = String(line.dropFirst(7)); return }
        if line == "READY" {
            ready = true
            launch.isEnabled = true
            checks.forEach { $0.isEnabled = true }
            progress.stopAnimation(nil)
            progress.isHidden = true
            clock.stringValue = "本地服务已就绪"
            let result = ["upgrade":"已备份数据并升级测试版。","repair":"已备份数据并修复测试版记录。","open":"测试版已就绪。"]
            stage.stringValue = (result[action] ?? "测试版安装成功。") + "可检查权限或打开工作区。"
            if action == "open" { openBrowser() }
        } else if let i = names.firstIndex(where:{ line.hasPrefix($0+" ") }) {
            checks[i].isEnabled = true
            checks[i].title = titles[i] + (line.contains("可读取") ? " · 可读取" : " · 无法访问")
            stage.stringValue = line
        } else {
            failed = line.hasPrefix("ERROR ")
            stage.stringValue = line
        }
    }
    func stopped() {
        child = nil
        if !failed { stage.stringValue = "服务已退出。请检查安装包与目录权限，再重试。" }
        failed = true
        ready = false
        launch.isEnabled = false
        checks.forEach { $0.isEnabled = false }
        retry.isEnabled = true
        progress.stopAnimation(nil)
        clock.stringValue = "服务未启动"
    }
    @objc func begin() {
        guard child == nil else { return }
        start = Date()
        failed = false
        progress.isHidden = false
        progress.startAnimation(nil)
        for b in checks + [launch,retry] { b.isEnabled = false }
        let root = Bundle.main.resourceURL!.appendingPathComponent("payload")
        let p = Process(), out = Pipe(), commands = Pipe()
        child = p
        input = commands
        p.executableURL = root.appendingPathComponent("runtime/bun")
        p.currentDirectoryURL = root
        p.arguments = ["--no-env-file","packaging/review/review.ts"]
        p.standardInput = commands
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        show("检查运行环境与访问权限…")
        do { try p.run() } catch { show("ERROR "+error.localizedDescription); stopped(); return }
        DispatchQueue.global().async {
            var buf = Data()
            while true {
                let data = out.fileHandleForReading.availableData
                if data.isEmpty { break }
                buf.append(data)
                while let i = buf.firstIndex(of:10) {
                    let s = String(decoding:buf[..<i],as:UTF8.self)
                    buf.removeSubrange(...i)
                    if s.hasPrefix("REVIEW ") {
                        DispatchQueue.main.async { self.show(String(s.dropFirst(7))) }
                    }
                }
            }
            p.waitUntilExit()
            DispatchQueue.main.async { self.stopped() }
        }
    }
    func windowShouldClose(_ sender:NSWindow) -> Bool { sender.miniaturize(nil); return false }
    func applicationWillTerminate(_ notification:Notification) { try? input?.fileHandleForWriting.close() }
}
let delegate = Review()
let app = NSApplication.shared
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
