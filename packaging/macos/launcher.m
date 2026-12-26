#import <Cocoa/Cocoa.h>

static NSDictionary *readJSON(NSString *file) {
  NSData *data = [NSData dataWithContentsOfFile:file];
  id result = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
  return [result isKindOfClass:NSDictionary.class] ? result : nil;
}

// Only the foreground can request deferral. The worker acknowledges it
// in its own journal before the UI reports that the old version is still live.
@interface InstallProgress : NSObject
@property(copy) NSString *root;
@property(copy) NSString *step;
@property(copy) NSString *waiting;
@property(strong) NSButton *later;
@property(strong) NSTextField *label;
@end
@implementation InstallProgress
- (void)setMilestone:(NSString *)value {
  self.step = value;
  NSString *prefix = @"waiting-for-idle ";
  NSString *identifier = [value hasPrefix:prefix] ? [value substringFromIndex:prefix.length] : nil;
  NSUUID *uuid = identifier ? [[NSUUID alloc] initWithUUIDString:identifier] : nil;
  self.waiting = [identifier isEqualToString:uuid.UUIDString.lowercaseString] ? identifier : nil;
  self.later.hidden = !self.waiting;
  self.later.enabled = YES;
}
- (void)postpone:(id)sender {
  if (!self.waiting) return;
  NSString *relative = [NSString stringWithFormat:@"transactions/%@/install-later", self.waiting];
  NSString *file = [self.root stringByAppendingPathComponent:relative];
  if ([[NSData data] writeToFile:file options:NSDataWritingWithoutOverwriting error:NULL] ||
      [[NSFileManager defaultManager] fileExistsAtPath:file]) {
    self.later.enabled = NO;
    self.label.stringValue = @"Checking whether the update can still be postponed…";
  } else self.label.stringValue = @"Could not request a delay. Try again before the service pauses.";
}
- (NSString *)failureTitle {
  NSDictionary *titles = @{@"rolled-back": @"Previous version restored", @"recovery-required": @"Continue restoring StillOn",
    @"port-occupied": @"StillOn’s local port is unavailable", @"access-blocked": @"Check installation permissions",
    @"in-progress": @"StillOn is still updating", @"active-work": @"Finish active work before updating",
    @"failed": @"StillOn did not switch versions", @"startup-blocked": @"StillOn could not start"};
  return titles[self.step ?: @""] ?: @"StillOn could not finish setup";
}
@end

// Match the desktop updater. A Beta sorts before the same three-part
// release, then historical fourth components sort after the release.
static NSArray<NSNumber *> *versionParts(NSString *value) {
  if (![value isKindOfClass:NSString.class]) return nil;
  NSString *pattern = @"\\Av?(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:\\.(0|[1-9][0-9]*)|-beta\\.([1-9][0-9]*))?\\z";
  NSRegularExpression *regex = [NSRegularExpression regularExpressionWithPattern:pattern options:0 error:NULL];
  NSTextCheckingResult *match = [regex firstMatchInString:value options:0 range:NSMakeRange(0, value.length)];
  if (!match) return nil;
  long long parts[5] = {0};
  for (NSUInteger i = 0; i < 5; i++) {
    NSRange range = [match rangeAtIndex:i + 1];
    if (range.location == NSNotFound) continue;
    parts[i] = [value substringWithRange:range].longLongValue;
    if (parts[i] > 9007199254740991LL) return nil;
  }
  return @[@(parts[0]), @(parts[1]), @(parts[2]), @(parts[4] ? -1 : parts[3]), @(parts[4])];
}

static BOOL newerVersion(NSString *target, NSString *current) {
  NSArray<NSNumber *> *a = versionParts(target), *b = versionParts(current);
  if (!a || !b) return NO;
  for (NSUInteger i = 0; i < a.count; i++) {
    NSComparisonResult order = [a[i] compare:b[i]];
    if (order != NSOrderedSame) return order == NSOrderedDescending;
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
    NSString *control = [root stringByAppendingPathComponent:@"control.json"];
    NSString *active = readJSON(control)[@"runtime"];
    // A previous first launch may have copied the runtime before creating
    // control.json. Ask for upgrade consent even when setup is incomplete.
    if (installed && ![[NSFileManager defaultManager] fileExistsAtPath:control]) {
      NSDictionary *staged = readJSON(marker);
      NSString *candidate = staged[@"runtime"];
      NSString *releases = [[root stringByAppendingPathComponent:@"releases"] stringByAppendingString:@"/"];
      if ([@"staged" isEqual:staged[@"phase"]] && [candidate isKindOfClass:NSString.class] &&
          [candidate hasPrefix:releases] && [candidate.stringByStandardizingPath hasPrefix:releases]) active = candidate;
    }
    NSString *incomingVersion = readJSON([runtime stringByAppendingPathComponent:@"package.json"])[@"version"];
    NSString *currentVersion = [active isKindOfClass:NSString.class] ? readJSON([active stringByAppendingPathComponent:@"package.json"])[@"version"] : nil;
    BOOL upgrade = (installed || migration) && newerVersion(incomingVersion, currentVersion);
    NSString *phase = readJSON([root stringByAppendingPathComponent:@"desktop-transition.json"])[@"phase"];
    BOOL pending = phase && ![@[@"failed", @"rolled-back", @"succeeded"] containsObject:phase];
    if (!uninstall && installed && !pending && newerVersion(@"0.8.10.3", currentVersion) && newerVersion(incomingVersion, @"0.8.10.3")) {
      NSAlert *bridge = [[NSAlert alloc] init];
      bridge.messageText = @"Install StillOn Preview 3 first";
      bridge.informativeText = [NSString stringWithFormat:@"You have StillOn %@. Install and open 0.8.11 Preview 3 (0.8.10.3) once. Then reopen this installer for %@. Your current service has been kept.", currentVersion, incomingVersion];
      [bridge addButtonWithTitle:@"Get Preview 3"];
      [bridge addButtonWithTitle:@"Close"];
      [NSApp activateIgnoringOtherApps:YES];
      if ([bridge runModal] == NSAlertFirstButtonReturn)
        [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"https://stillon.cc/setup/preview-3/"]];
      return 0;
    }
    if (migration) upgrade = NO;
    if (uninstall || migration || upgrade || !installed) {
      NSAlert *prompt = [[NSAlert alloc] init];
      prompt.messageText = uninstall ? @"Remove StillOn background services?" : migration ? @"Migrate to the installer version?" : upgrade ? [NSString stringWithFormat:@"Upgrade StillOn from %@ to %@?", currentVersion, incomingVersion] : @"Set up StillOn on this Mac?";
      prompt.informativeText = uninstall
        ? @"Your chats, settings, themes and skins will be kept. You can then remove StillOn from Applications."
        : migration
          ? @"A registered source service may need a Git download and a local build rehearsal. Continue only for your own trusted source checkout. Your chats, settings, themes and connection settings will be kept. Source code changes stay in the previous runtime and are not applied to the installer version. Finish active agent tasks and close embedded terminals first. Future updates download prebuilt programs."
          : upgrade
          ? @"StillOn waits up to 10 minutes for spinning conversations or maintenance. When ready it closes embedded terminals and may interrupt background work. Compatible updates keep data in place. A migration may need a backup."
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
    elapsed.frame = NSMakeRect(24, 25, 312, 24);
    InstallProgress *progress = [[InstallProgress alloc] init];
    progress.root = root;
    progress.label = label;
    progress.later = [NSButton buttonWithTitle:@"Install later" target:progress action:@selector(postpone:)];
    progress.later.frame = NSMakeRect(334, 21, 130, 32);
    progress.later.hidden = YES;
    [window.contentView addSubview:progress.later];
    [window.contentView addSubview:elapsed];
    __block NSDate *started = [NSDate date];
    NSTimer *timer = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *t) {
      int seconds = (int)-started.timeIntervalSinceNow;
      elapsed.stringValue = [NSString stringWithFormat:@"Elapsed: %ds%@", seconds,
        progress.waiting ? @"  ·  Waiting up to 10 minutes" : seconds >= 60 ? @"  ·  Checking progress" : @""];
    }];
    [window.contentView addSubview:label];
    [window center]; [window makeKeyAndOrderFront:nil]; [NSApp activateIgnoringOtherApps:YES];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      for (;;) {
        __block BOOL retry = NO;
        @autoreleasepool {
          NSTask *task = [[NSTask alloc] init];
          task.executableURL = [NSURL fileURLWithPath:[runtime stringByAppendingPathComponent:@"runtime/bun"]];
          NSMutableArray *args = [NSMutableArray arrayWithObjects:@"--no-env-file", [runtime stringByAppendingPathComponent:@"bin/desktop"], nil];
          if (uninstall) [args addObject:@"--uninstall"];
          else if (migration) [args addObject:@"--migrate"];
          else if (upgrade) [args addObject:@"--update"];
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
                NSString *milestone = @"STILLON_DESKTOP_STEP: ";
                if ([text hasPrefix:milestone]) {
                  NSString *name = [[text substringFromIndex:milestone.length] stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
                  dispatch_async(dispatch_get_main_queue(), ^{ [progress setMilestone:name]; });
                } else if ([text hasPrefix:prefix]) {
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
          dispatch_sync(dispatch_get_main_queue(), ^{
            [window orderOut:nil];
            if (failed) {
              NSAlert *alert = [[NSAlert alloc] init];
              alert.messageText = [progress failureTitle];
              alert.informativeText = message.length ? message : label.stringValue;
              BOOL canRetry = !uninstall && launched;
              if (canRetry) [alert addButtonWithTitle:[progress.step isEqualToString:@"recovery-required"] ? @"Continue recovery" :
                [progress.step isEqualToString:@"in-progress"] ? @"Check progress" : @"Retry"];
              [alert addButtonWithTitle:@"Close"];
              if ([alert runModal] == NSAlertFirstButtonReturn && canRetry) {
                retry = YES;
                [progress setMilestone:@"check"];
                label.stringValue = @"Checking your installation…";
                started = [NSDate date];
                [window makeKeyAndOrderFront:nil];
                return;
              }
            } else if ([progress.step isEqualToString:@"postponed"] || [label.stringValue hasPrefix:@"Setup complete."] || [label.stringValue hasPrefix:@"StillOn is ready. Open "]) {
              NSAlert *alert = [[NSAlert alloc] init];
              alert.messageText = @"StillOn";
              alert.informativeText = label.stringValue;
              [alert runModal];
            }
            [timer invalidate];
            if (!failed && !uninstall && !installed && !upgrade && ![progress.step isEqualToString:@"postponed"]) reviewPermissions();
            [NSApp terminate:nil];
          });
        }
        if (!retry) break;
      }
    });
    [NSApp run];
  }
  return 0;
}
