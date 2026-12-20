#import <Cocoa/Cocoa.h>

static NSDictionary *readJSON(NSString *file) {
  NSData *data = [NSData dataWithContentsOfFile:file];
  return data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
}

static BOOL newerVersion(NSString *target, NSString *current) {
  if (!target || !current) return NO;
  NSArray *a = [target componentsSeparatedByString:@"."];
  NSArray *b = [current componentsSeparatedByString:@"."];
  for (NSUInteger i = 0; i < MAX(a.count, b.count); i++) {
    NSInteger x = i < a.count ? [a[i] integerValue] : 0;
    NSInteger y = i < b.count ? [b[i] integerValue] : 0;
    if (x != y) return x > y;
  }
  return NO;
}

static void reviewPermissions(void) {
  NSString *helper = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/StillOn/Agent/StillOn Agent.app"];
  BOOL installed = [[NSFileManager defaultManager] fileExistsAtPath:helper];
  NSAlert *review = [[NSAlert alloc] init];
  review.messageText = @"Review StillOn Agent permissions";
  review.informativeText = installed
    ? @"Check StillOn Agent in Privacy & Security. Files & Folders covers selected folders. Full Disk Access includes sensitive files. Review Accessibility for control, Screen Recording for capture, and Automation for other apps only if needed.\n\nPrevious Bun permissions may not transfer. macOS shows the actual grants. Reopen this guide by holding Option when opening StillOn."
    : @"The StillOn Agent helper was not found. Complete desktop setup before granting permissions. Existing installations may need an installer upgrade.";
  [review addButtonWithTitle:@"Done"];
  if (installed) [review addButtonWithTitle:@"Open Privacy & Security"];
  if ([review runModal] == NSAlertSecondButtonReturn) {
    [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[[NSURL fileURLWithPath:helper]]];
    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy"]];
  }
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    NSString *bundle = [[NSBundle mainBundle] resourcePath];
    NSString *runtime = [bundle stringByAppendingPathComponent:@"payload"];
    BOOL uninstall = argc > 1 && strcmp(argv[1], "--uninstall") == 0;
    if ([NSEvent modifierFlags] & NSEventModifierFlagOption) {
      NSAlert *actions = [[NSAlert alloc] init]; actions.messageText = @"StillOn";
      actions.informativeText = @"Open your workspace, or remove the background services before uninstalling the app.";
      [actions addButtonWithTitle:@"Open workspace"]; [actions addButtonWithTitle:@"Remove background services"]; [actions addButtonWithTitle:@"Cancel"];
      [actions addButtonWithTitle:@"Review permissions"];
      NSModalResponse choice = [actions runModal];
      if (choice == NSAlertFirstButtonReturn + 3) { reviewPermissions(); return 0; }
      if (choice == NSAlertThirdButtonReturn) return 0;
      uninstall = choice == NSAlertSecondButtonReturn;
    }
    NSString *marker = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/StillOn/ManagedUpdates/desktop.json"];
    NSString *root = [marker stringByDeletingLastPathComponent];
    BOOL installed = [[NSFileManager defaultManager] fileExistsAtPath:marker];
    BOOL migration = !installed && ([[NSFileManager defaultManager] fileExistsAtPath:[root stringByAppendingPathComponent:@"deployment.json"]] ||
      [[NSFileManager defaultManager] fileExistsAtPath:[root stringByAppendingPathComponent:@"service-registration.json"]]);
    NSString *active = readJSON([root stringByAppendingPathComponent:@"control.json"])[@"runtime"];
    BOOL upgrade = installed && newerVersion(readJSON([runtime stringByAppendingPathComponent:@"package.json"])[@"version"], active ? readJSON([active stringByAppendingPathComponent:@"package.json"])[@"version"] : nil);
    if (uninstall || migration || upgrade || !installed) {
      NSAlert *prompt = [[NSAlert alloc] init];
      prompt.messageText = uninstall ? @"Remove StillOn background services?" : migration ? @"Migrate to the installer version?" : upgrade ? @"Upgrade StillOn?" : @"Set up StillOn on this Mac?";
      prompt.informativeText = uninstall
        ? @"Your chats, settings, themes and skins will be kept. You can then remove StillOn from Applications."
        : migration
          ? @"A registered source service may need a Git download and a local build rehearsal. Continue only for your own trusted source checkout. Your chats, settings, themes and connection settings will be kept. Source code changes stay in the previous runtime and are not applied to the installer version. Finish active agent tasks and close embedded terminals first. Future updates download prebuilt programs."
          : upgrade
          ? @"Install the newer version from this app. Your data is backed up before switching; the previous version is restored if the update fails. Finish active agent tasks and close embedded terminals first."
          : @"StillOn runs in the background and starts when you sign in. Your workspace opens in your browser. You can set up Codex in StillOn or use an existing Claude Code installation.";
      [prompt addButtonWithTitle:uninstall ? @"Remove services" : migration ? @"Migrate and open" : upgrade ? @"Upgrade and open" : @"Set up and open"];
      [prompt addButtonWithTitle:@"Cancel"];
      [NSApp activateIgnoringOtherApps:YES];
      if ([prompt runModal] != NSAlertFirstButtonReturn) return 0;
    }
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 488, 158)
      styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    window.title = @"StillOn";
    NSTextField *label = [NSTextField labelWithString:uninstall ? @"Removing background services…" : @"Checking your installation…"];
    label.frame = NSMakeRect(24, 65, 440, 68);
    label.maximumNumberOfLines = 3;
    label.lineBreakMode = NSLineBreakByWordWrapping;
    NSTextField *elapsed = [NSTextField labelWithString:@"Elapsed: 0s"];
    elapsed.frame = NSMakeRect(24, 25, 440, 24);
    [window.contentView addSubview:elapsed];
    NSDate *started = [NSDate date];
    NSTimer *timer = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *t) {
      int seconds = (int)-started.timeIntervalSinceNow;
      elapsed.stringValue = [NSString stringWithFormat:@"Elapsed: %ds%@", seconds,
        seconds >= 60 ? @"  ·  Waiting for the current step to finish" : @""];
    }];
    [window.contentView addSubview:label];
    [window center]; [window makeKeyAndOrderFront:nil]; [NSApp activateIgnoringOtherApps:YES];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      NSTask *task = [[NSTask alloc] init];
      task.executableURL = [NSURL fileURLWithPath:[runtime stringByAppendingPathComponent:@"runtime/bun"]];
      NSMutableArray *args = [NSMutableArray arrayWithObjects:@"--no-env-file", [runtime stringByAppendingPathComponent:@"bin/desktop"], nil];
      if (uninstall) [args addObject:@"--uninstall"];
      else if (migration) [args addObject:@"--migrate"];
      else if (upgrade) [args addObject:@"--update"];
      if (upgrade) {
        NSMutableDictionary *env = [[[NSProcessInfo processInfo] environment] mutableCopy];
        env[@"STILLON_INTERACTIVE_STORAGE"] = @"1";
        task.environment = env;
      }
      task.arguments = args;
      task.currentDirectoryURL = [NSURL fileURLWithPath:runtime];
      NSPipe *pipe = [NSPipe pipe]; task.standardOutput = pipe; task.standardError = pipe;
      NSError *error = nil;
      BOOL launched = [task launchAndReturnError:&error];
      NSMutableData *data = [NSMutableData data];
      if (launched) {
        FILE *stream = fdopen(dup(pipe.fileHandleForReading.fileDescriptor), "r");
        if (stream) {
          char *line = NULL;
          size_t capacity = 0;
          ssize_t count;
          while ((count = getline(&line, &capacity, stream)) >= 0) {
            NSString *text = [[NSString alloc] initWithBytes:line length:count encoding:NSUTF8StringEncoding];
            NSString *prefix = @"STILLON_DESKTOP_PROGRESS: ";
            if ([text hasPrefix:prefix]) {
              NSString *step = [[text substringFromIndex:prefix.length] stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
              dispatch_async(dispatch_get_main_queue(), ^{ label.stringValue = step; });
            } else if (data.length < 65536) [data appendBytes:line length:count];
          }
          free(line);
          fclose(stream);
        } else [data appendData:[pipe.fileHandleForReading readDataToEndOfFile]];
      }
      if (launched) [task waitUntilExit];
      NSString *message = launched ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : error.localizedDescription;
      BOOL failed = !launched || task.terminationStatus != 0;
      dispatch_async(dispatch_get_main_queue(), ^{
        [timer invalidate];
        [window orderOut:nil];
        if (failed) {
          NSAlert *alert = [[NSAlert alloc] init]; alert.messageText = @"StillOn needs attention";
          alert.informativeText = [NSString stringWithFormat:@"%@\n%@", label.stringValue, message ?: @"Could not start StillOn."];
          [alert runModal];
        } else if ([label.stringValue hasPrefix:@"Setup complete."] || [label.stringValue hasPrefix:@"StillOn is ready. Open "]) {
          NSAlert *alert = [[NSAlert alloc] init];
          alert.messageText = @"StillOn";
          alert.informativeText = label.stringValue;
          [alert runModal];
        }
        if (!failed && !uninstall && !installed) reviewPermissions();
        [NSApp terminate:nil];
      });
    });
    [NSApp run];
  }
  return 0;
}
