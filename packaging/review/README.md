# Local installer review

Build on Apple Silicon using Xcode command line tools, Bun 1.3.14, npm, Go 1.24+ and zip. Use a fresh checkout, install frozen dependencies, then run:

    bun run check
    bun test packaging/review/review.test.ts
    bash packaging/review/stage.sh
    bash packaging/review/build-mac.sh
    bash packaging/review/build-windows.sh

The local artifacts in dist/review have no release workflow. Do not publish to
the update feed. The ad-hoc macOS app and unsigned Windows x64 launcher run
the real local server with a separate data directory and no managed updates.
This does not isolate OS files, model accounts or provider history. Use a
dedicated test account. No Connect deployment is configured.

Windows stages files under LocalAppData/Programs/StillOnReview and runs Bun
directly. Reopen the EXE to launch again. The Mac app supports an optional
login item and on-demand directory checks from the server. Quitting ends the
server. This harness does not install production startup tasks, test the
production helper's privacy identity or exercise production update migrations.
Use the standard installers on clean machines for those checks.

To remove, disable login in the Mac app, quit and remove the app or remove the
Windows program directory and downloaded EXE. Keep ~/.stillon-install-review
until all work in the test profile has been reviewed.

Build 3 reads only production registration markers for a status label. It
never takes over the production port. A populated review profile without a
receipt is treated as an older review. Upgrades and receipt repairs take
verified snapshots in ~/.stillon-install-review-state/backups before startup.
The same build opens the browser after health checks. Keep both profile
directories together; missing data with an existing receipt blocks startup.
The Windows EXE can repair its own core files. No production data is copied.
