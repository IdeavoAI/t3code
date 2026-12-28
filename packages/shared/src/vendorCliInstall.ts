/**
 * The vendors' own install scripts for the CLIs T3 Code can set up on first run. The server runs
 * these and the clients show them, so both read this one table. None needs Node or sudo.
 */
const VENDOR_CLI_INSTALL_COMMANDS = {
  claudeAgent: {
    binary: "claude",
    posix: "curl -fsSL https://claude.ai/install.sh | bash",
    windows: "irm https://claude.ai/install.ps1 | iex",
  },
  codex: {
    binary: "codex",
    // CODEX_NON_INTERACTIVE skips the script's "Start Codex now?" prompt.
    posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
    windows: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
  },
  antigravity: {
    binary: "agy",
    posix: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    windows: "irm https://antigravity.google/cli/install.ps1 | iex",
  },
  opencode: {
    binary: "opencode",
    posix: "curl -fsSL https://opencode.ai/install | bash",
    windows: [
      "$ErrorActionPreference='Stop'",
      "$ProgressPreference='SilentlyContinue'",
      "[Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor 3072",
      "$q=[char]34",
      "$avx2=try{(Add-Type -Name Cpu -Namespace OpenCodeInstall -PassThru -MemberDefinition ('[DllImport('+$q+'kernel32.dll'+$q+')] public static extern bool IsProcessorFeaturePresent(int f);'))::IsProcessorFeaturePresent(40)}catch{$false}",
      "$target=if($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_IDENTIFIER -like 'ARM*'){'arm64'}elseif($avx2){'x64'}else{'x64-baseline'}",
      "$package=Invoke-RestMethod ('https://registry.npmjs.org/@opencode%2fcli-windows-'+$target+'/latest')",
      "$tmp=Join-Path ([IO.Path]::GetTempPath()) ('opencode-'+[guid]::NewGuid())",
      "New-Item -ItemType Directory -Path $tmp | Out-Null",
      "try{Invoke-WebRequest -UseBasicParsing -Uri $package.dist.tarball -OutFile (Join-Path $tmp 'cli.tgz'); & (Join-Path ([Environment]::SystemDirectory) 'tar.exe') -xzf (Join-Path $tmp 'cli.tgz') -C $tmp package/bin/opencode.exe; if($LASTEXITCODE){throw 'Could not extract opencode.exe.'}; $bin=Join-Path $env:USERPROFILE '.opencode\\bin'; New-Item -ItemType Directory -Force -Path $bin | Out-Null; Move-Item -Force (Join-Path $tmp 'package\\bin\\opencode.exe') (Join-Path $bin 'opencode.exe')}finally{Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue}",
    ].join("; "),
  },
} as const;

export type VendorCliInstallDriver = keyof typeof VENDOR_CLI_INSTALL_COMMANDS;

function isVendorCliInstallDriver(driver: string): driver is VendorCliInstallDriver {
  return Object.hasOwn(VENDOR_CLI_INSTALL_COMMANDS, driver);
}

export function vendorCliInstallCommand(
  driver: VendorCliInstallDriver,
  platform: "darwin" | "linux" | "windows" | "unknown",
): string {
  const commands = VENDOR_CLI_INSTALL_COMMANDS[driver];
  return platform === "windows" ? commands.windows : commands.posix;
}

export function vendorCliBinary(driver: VendorCliInstallDriver): string {
  return VENDOR_CLI_INSTALL_COMMANDS[driver].binary;
}

/**
 * Where each script puts its CLI, given the env the script runs with. None of them changes the
 * PATH of a process that is already running, so the server appends these to the PATH it gives
 * providers.
 */
export function vendorCliInstallDirectory(
  driver: VendorCliInstallDriver,
  input: {
    readonly platform: NodeJS.Platform;
    readonly home: string;
    readonly env: NodeJS.ProcessEnv;
  },
): string {
  const windows = input.platform === "win32";
  const read = (name: string) =>
    (windows
      ? Object.entries(input.env).findLast(([key]) => key.toUpperCase() === name)?.[1]
      : input.env[name]
    )?.trim() || undefined;
  if (!windows) {
    const home = read("HOME") ?? input.home;
    return driver === "opencode" ? `${home}/.opencode/bin` : `${home}/.local/bin`;
  }
  const profile = read("USERPROFILE") ?? input.home;
  const localAppData = read("LOCALAPPDATA") ?? `${profile}\\AppData\\Local`;
  switch (driver) {
    case "claudeAgent":
      return `${profile}\\.local\\bin`;
    case "codex":
      return `${localAppData}\\Programs\\OpenAI\\Codex\\bin`;
    case "antigravity":
      return `${localAppData}\\agy\\bin`;
    case "opencode":
      return `${profile}\\.opencode\\bin`;
  }
}

export function vendorCliInstallDirectories(input: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
}): ReadonlyArray<string> {
  const drivers = Object.keys(VENDOR_CLI_INSTALL_COMMANDS).filter(isVendorCliInstallDriver);
  return [...new Set(drivers.map((driver) => vendorCliInstallDirectory(driver, input)))];
}
