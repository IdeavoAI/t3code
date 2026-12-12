import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Mac from "effect/crypto/Mac";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as ProcessRunner from "../processRunner.ts";

const LOOKUP_TIMEOUT = Duration.seconds(5);
const DEVICE_ID_KEY = new TextEncoder().encode("ideavo-core");

const firstMatch = (pattern: RegExp) => (text: string) => pattern.exec(text)?.[1]?.trim();

const machineId = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  if (platform === "darwin") {
    const output = yield* runner.run({
      command: "/usr/sbin/ioreg",
      args: ["-rd1", "-c", "IOPlatformExpertDevice"],
      timeout: LOOKUP_TIMEOUT,
    });
    return firstMatch(/"IOPlatformUUID" = "([^"]+)"/)(output.stdout);
  }
  if (platform === "win32") {
    const output = yield* runner.run({
      command: "reg",
      args: ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
      timeout: LOOKUP_TIMEOUT,
    });
    return firstMatch(/MachineGuid\s+REG_SZ\s+(\S+)/)(output.stdout);
  }
  for (const path of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    const contents = yield* fs.readFileString(path).pipe(Effect.option);
    const id = Option.getOrUndefined(contents)?.trim();
    if (id) return id;
  }
  return undefined;
}).pipe(Effect.orElseSucceed(() => undefined));

/**
 * The same for every install of Core on this machine and OS user, so signing in again after a
 * reinstall replaces that device's key. Hashed so the hardware id never leaves the machine.
 */
export const resolveDeviceId = Effect.fn("ideavo.resolveDeviceId")(function* (fallback: string) {
  const mac = yield* Mac.Mac;
  const username = (yield* HostProcess.Username) ?? "";
  const source = (yield* machineId) ?? fallback;
  const key = yield* Mac.key(Mac.hmacSha256, DEVICE_ID_KEY);
  const signature = yield* mac.sign(key, new TextEncoder().encode(`${source}\0${username}`));
  return Hex.encode(signature);
});
