// Make the built CLI executable. chmod is a no-op/unsupported on Windows, so the
// previous `chmod +x` broke `npm run build` there — do it in Node and swallow failure.
import { chmodSync } from "node:fs";

const cli = new URL("../dist/cli.js", import.meta.url);
try {
  chmodSync(cli, 0o755);
} catch {
  // Windows (and any FS without POSIX perms): the bit isn't needed there.
}
