import { describe, expect, it } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  it.each(["ideavo-core"])("returns to %s Welcome and the selected settings instance", (scheme) => {
    expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
      `${scheme}://app/welcome#agents:machine-id`,
    );
    expect(
      providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
    ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
  });
  it.each([
    "ideavo-core://app/",
    "ideavo-core://app/new",
    "ideavo-core://app/draft/draft-1",
    "ideavo-core://app/db2c0a0b-453e-47d0-a517-9c132f235548/thread-1",
    "http://127.0.0.1:5733/db2c0a0b-453e-47d0-a517-9c132f235548/thread-1",
  ])("returns to the chat at %s", (url) => expect(providerAuthReturnUrl(url)).toBe(url));
  it.each([
    "ideavo-core://attacker/welcome",
    "ideavo-core://app/welcome/../evil",
    "https://attacker.example/welcome",
    "ideavo-core://app/pair#token=attacker",
    "ideavo-core://app/connect",
    "ideavo-core://app/projects/key",
    "https://attacker.example/db2c0a0b-453e-47d0-a517-9c132f235548/thread-1",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
});
