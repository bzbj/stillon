#import <Cocoa/Cocoa.h>

static void sendLine(NSString *message) {
  puts(message.UTF8String);
  fflush(stdout);
}

@interface StillOnMenu : NSObject
@property(nonatomic, strong) NSStatusItem *item;
@property(nonatomic, strong) NSMenuItem *status;
@end

@implementation StillOnMenu
- (void)openWorkspace { sendLine(@"open"); }
- (void)checkUpdates { sendLine(@"check"); }
- (void)receive:(NSString *)line {
  NSRange space = [line rangeOfString:@" "];
  if (space.location == NSNotFound) return;
  NSString *kind = [line substringToIndex:space.location];
  NSString *text = [line substringFromIndex:NSMaxRange(space)];
  BOOL offer = [kind isEqualToString:@"offer"];
  if (!offer) self.status.title = text;
  if (!offer && ![kind isEqualToString:@"notice"]) return;
  NSAlert *dialog = [[NSAlert alloc] init];
  dialog.messageText = offer ? [@"StillOn update available: " stringByAppendingString:text] : text;
  if (offer) {
    dialog.informativeText = @"StillOn will download now and restart after your work finishes.";
    [dialog addButtonWithTitle:@"Update when idle"];
    [[dialog addButtonWithTitle:@"Later"] setKeyEquivalent:@"\033"];
  }
  [NSApp activateIgnoringOtherApps:YES];
  NSModalResponse choice = [dialog runModal];
  if (offer) sendLine([(choice == NSAlertFirstButtonReturn ? @"install " : @"later ") stringByAppendingString:text]);
}
- (void)start:(NSString *)version {
  self.item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  self.item.button.title = @"StillOn";
  NSMenu *menu = [[NSMenu alloc] init];
  [menu addItemWithTitle:[@"StillOn " stringByAppendingString:version] action:nil keyEquivalent:@""];
  self.status = [menu addItemWithTitle:@"Starting..." action:nil keyEquivalent:@""];
  [menu addItem:NSMenuItem.separatorItem];
  [menu addItemWithTitle:@"Open workspace" action:@selector(openWorkspace) keyEquivalent:@""].target = self;
  [menu addItemWithTitle:@"Check for updates…" action:@selector(checkUpdates) keyEquivalent:@""].target = self;
  self.item.menu = menu;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    char line[512];
    while (fgets(line, sizeof line, stdin)) {
      @autoreleasepool {
        NSString *message = [@(line) stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
        dispatch_async(dispatch_get_main_queue(), ^{ [self receive:message]; });
      }
    }
    dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
  });
}
@end

int main(int argc, const char **argv) {
  if (argc != 2) return 1;
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    StillOnMenu *menu = [[StillOnMenu alloc] init];
    [menu start:@(argv[1])];
    [NSApp run];
  }
  return 0;
}
