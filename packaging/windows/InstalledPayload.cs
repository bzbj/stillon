using System;
using System.IO;
using System.Security.Cryptography;

// Payload handoff is confined to one generated directory. Never accept a
// command, arbitrary path, junction or symlink from the installation pointer.
internal static class InstalledPayload {
  // Keep both the pre-install bridge check and the launcher's upgrade
  // confirmation in sync with the desktop updater.
  static long[] VersionParts(string value) {
    if (value == null) return null;
    var match = System.Text.RegularExpressions.Regex.Match(value,
      @"\Av?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:\.(0|[1-9][0-9]*)|-beta\.([1-9][0-9]*))?\z");
    if (!match.Success) return null;
    long[] parts = new long[5];
    for (int i = 0; i < parts.Length; i++) {
      var group = match.Groups[i + 1];
      if (group.Success && (!Int64.TryParse(group.Value, out parts[i]) || parts[i] > 9007199254740991L)) return null;
    }
    if (parts[4] > 0) parts[3] = -1;
    return parts;
  }

  internal static bool Newer(string target, string current) {
    var a = VersionParts(target);
    var b = VersionParts(current);
    if (a == null || b == null) return false;
    for (int i = 0; i < a.Length; i++) {
      if (a[i] != b[i]) return a[i] > b[i];
    }
    return false;
  }

  internal static bool RequiresPreview(string current, string incoming) {
    const string bridge = "0.8.10.3";
    return Newer(bridge, current) && Newer(incoming, bridge);
  }

  static void RequirePlain(string path) {
    if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
      throw new IOException("A StillOn installation folder or file is linked. Check the installation location.");
  }

  internal static string StagedPath(string managed, Guid id) {
    return Path.Combine(managed, "releases", "desktop-stage-" + id.ToString("N"));
  }

  internal static string Resolve(string app, string managed) {
    RequirePlain(app);
    string original = Path.Combine(app, "payload");
    if (Directory.Exists(original)) { RequirePlain(original); return original; }
    string pointer = Path.Combine(app, "runtime.id");
    RequirePlain(pointer);
    if (new FileInfo(pointer).Length != 32) throw new IOException("Invalid StillOn installation reference.");
    string text = File.ReadAllText(pointer);
    Guid id;
    if (!Guid.TryParseExact(text, "N", out id) || text != id.ToString("N")) throw new IOException("Invalid StillOn installation reference.");
    RequirePlain(managed);
    RequirePlain(Path.Combine(managed, "releases"));
    string result = StagedPath(managed, id);
    RequirePlain(result);
    return result;
  }

  static bool MatchesFile(string file, string digest) {
    RequirePlain(file);
    using (var stream = File.OpenRead(file))
    using (var hash = SHA256.Create()) {
      return String.Equals(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", ""), digest, StringComparison.OrdinalIgnoreCase);
    }
  }

  // The installed desktop command independently checks the entire inventory.
  // Only a build mismatch or unusable handoff should cause Inno to unpack again.
  internal static bool Matches(string payload, string manifest, string runtime, string entry) {
    if (!MatchesFile(Path.Combine(payload, "stillon-bundle.json"), manifest)) return false;
    RequirePlain(Path.Combine(payload, "bin"));
    RequirePlain(Path.Combine(payload, "runtime"));
    return MatchesFile(Path.Combine(payload, "bin", "desktop"), entry) &&
           MatchesFile(Path.Combine(payload, "runtime", "bun.exe"), runtime);
  }
}
