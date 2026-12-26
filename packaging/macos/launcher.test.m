// Exercise the launcher's actual decision without opening a window or
// registering a service on the build machine.
#import <Cocoa/Cocoa.h>
#define main stillOnLauncherMain
#import "launcher.m"
#undef main

int main(void) {
  @autoreleasepool {
    NSArray<NSString *> *versions = @[@"0.8.10.2", @"0.8.10.3", @"0.9.7.2", @"0.9.8-beta.1",
                                     @"0.9.8-beta.2", @"0.9.8-beta.10", @"0.9.8", @"0.9.8.1"];
    for (NSUInteger i = 0; i < versions.count; i++) {
      for (NSUInteger j = 0; j < versions.count; j++) {
        if (newerVersion(versions[i], versions[j]) != (i > j)) {
          NSLog(@"Unexpected upgrade decision from %@ to %@", versions[j], versions[i]);
          return 1;
        }
      }
    }
    if (newerVersion(@"0.9.8.0", @"0.9.8") || newerVersion(@"0.9.8-beta.01", @"0.9.7")) return 1;
  }
  return 0;
}
