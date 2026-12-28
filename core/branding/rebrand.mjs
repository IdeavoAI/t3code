#!/usr/bin/env node
// Applies Core's branding to an upstream T3 Code tree. Run after each upstream sync:
//   node core/branding/rebrand.mjs           rewrite the working tree
//   node core/branding/rebrand.mjs --check   list files that would change, exit 1 if any
// It regenerates translations and carries each language's over to the renamed keys.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const I18N_APPS = ["apps/desktop", "apps/web", "apps/mobile"];
const translationsDir = (app) => NodePath.join(root, app, "src", "i18n", "translations");
const readJson = (path) => JSON.parse(NodeFS.readFileSync(path, "utf8"));

const root = NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..", "..");
const overlay = NodePath.join(root, "core", "branding", "overlay");
// Upstream files the overlay replaces under another name.
const REMOVED = ["apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml"];

const SCOPE_PATHS = ["apps/server", "apps/web", "apps/desktop", "packages", "scripts"];
const INCLUDE = [/^apps\/(server|web|desktop)\//, /^packages\//, /^scripts\//];

// Upstream's own name stays where it describes upstream, old installs or recorded fixtures.
const EXCLUDE = [
  /\.mdx?$/,
  // Regenerated from the rewritten source instead, so every language stays in step.
  /\/i18n\/translations\//,
  // Core ships no mobile app, AUR package or hosted app-link domain.
  /^scripts\/mobile[-/]/,
  /^scripts\/aur-release\.test\.ts$/,
  /^apps\/web\/public\/\.well-known\//,
  /\/testkit\/fixtures\//,
  /\.ndjson$/,
  /^apps\/server\/integration\//,
  /^apps\/server\/scripts\/acp-mock-agent\.ts$/,
  /^apps\/server\/src\/speech\/SpeechService\.test\.ts$/,
  /^apps\/desktop\/src\/app\/DesktopLegacyLocalStorage\.ts$/,
  /^apps\/desktop\/src\/app\/DesktopUserData(\.test)?\.ts$/,
  /^apps\/web\/src\/components\/cloud\/HostRequests\.tsx$/,
  /^apps\/web\/src\/components\/ui\/standalone-page\.tsx$/,
  /^apps\/web\/vite\/desktopFrontend\.ts$/,
  /^packages\/shared\/src\/(paletteSearch|speech)\.test\.ts$/,
  /^scripts\/(scenarios\/|resolve-nightly-release\.ts|release-smoke\.ts|notify-discord-release\.ts)/,
];

// Order matters: longer and more specific forms first.
const RULES = [
  // Tests that need an install path with spaces keep one.
  ["/opt/T3 Code (Beta)", "/opt/Core Beta"],
  ["T3 Code (Beta)", "Core"],
  ["T3 Code (Dev)", "Core (Dev)"],
  ["T3 Code (Nightly)", "Core (Nightly)"],
  ["T3 Code (Alpha)", "Core (Alpha)"],
  ["T3-Code", "Core"],
  ["T3 Code", "Core"],
  ["com.t3tools.t3code", "ai.ideavo.core"],
  ["com.t3tools.T3Code", "ai.ideavo.Core"],
  ["T3CODE_HOME", "IDEAVO_CORE_HOME"],
  ["t3code_home", "ideavo_core_home"],
  ["t3code.service", "ideavo-core.service"],
  ["t3code-task.xml", "ideavo-core-task.xml"],
  ['t3code.desktop"', 'ideavo-core.desktop"'],
  ["x-scheme-handler/t3code", "x-scheme-handler/ideavo-core"],
  ["t3code-v2", "ideavo-core"],
  ["t3code-dev", "ideavo-core-dev"],
  ["t3code-PC-", "ideavo-core-PC-"],
  ["t3-v2-profile-", "ideavo-profile-"],
  ["t3code://", "ideavo-core://"],
];

// Bare names that are also package names or imports elsewhere: only rewritten in these files.
const HOME_DIR = [
  [/"\.t3"/g, '".ideavo-core"'],
  [/~\/\.t3\b/g, "~/.ideavo-core"],
];
const APP_DIR = [
  [/"t3code"/g, '"ideavo-core"'],
  [/"t3code:"/g, '"ideavo-core:"'],
  [/`t3code-\$\{/g, "`ideavo-core-${"],
];
// Core's desktop installs its command as `ideavo`; in WSL the server's own `t3` is installed.
const CLI_COMMAND = (line) =>
  /WSL/u.test(line) ? line : line.replace(/(?<![./~\w-])t3(?![\w.\-/@])/gu, "ideavo");
const SCOPED_RULES = [
  [
    /^apps\/(desktop\/src\/app\/DesktopCliCommand|web\/src\/components\/settings\/CliCommandSettingsRow)\.tsx?$/,
    CLI_COMMAND,
  ],
  [
    /^(apps\/desktop\/src\/app\/DesktopStatePaths|apps\/server\/src\/(cli\/browser|os-jank)|scripts\/dev-runner)\.ts$/,
    HOME_DIR,
  ],
  // Its tests keep the worktree's own .t3 and move only the home one.
  [
    /^scripts\/dev-runner\.test\.ts$/,
    [
      [/~\/\.t3\b/g, "~/.ideavo-core"],
      [/"\/home\/dev\/\.t3\/"/g, '"/home/dev/.ideavo-core/"'],
      [/join\(home, "\.t3"/g, 'join(home, ".ideavo-core"'],
    ],
  ],
  [
    /^(apps\/desktop\/src\/(electron\/ElectronProtocol|snapShot\/\w+)\.ts|apps\/desktop\/scripts\/electron-launcher\.mjs|apps\/server\/src\/(cloud\/bootService|serviceLauncher)\.ts|packages\/shared\/src\/(promptLinks|codexAuthHandoff)\.ts|scripts\/build-desktop-artifact\.ts)$/,
    APP_DIR,
  ],
];

// Comments name the upstream project on purpose; only code, copy and config change.
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#(?!!))/;

function rebrandLine(path, line, comments) {
  if (!comments && COMMENT_LINE.test(line)) return line;
  let next = line;
  for (const [from, to] of RULES) next = next.split(from).join(to);
  for (const [pattern, rules] of SCOPED_RULES) {
    if (!pattern.test(path)) continue;
    if (typeof rules === "function") next = rules(next);
    else for (const [from, to] of rules) next = next.replace(from, to);
  }
  return next;
}

function rebrand(path, text, comments = false) {
  return text
    .split("\n")
    .map((line) => rebrandLine(path, line, comments))
    .join("\n");
}

const inScope = (path) => INCLUDE.some((p) => p.test(path)) && !EXCLUDE.some((p) => p.test(path));

export function rebrandFile(path, text, { comments = false } = {}) {
  return inScope(path) ? rebrand(path, text, comments) : text;
}

function main() {
  const check = process.argv.includes("--check");
  const files = NodeChildProcess.execFileSync("git", ["ls-files", "-z", "--", ...SCOPE_PATHS], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter((path) => path && inScope(path));
  const changed = [];
  for (const path of files) {
    const full = NodePath.join(root, path);
    if (!NodeFS.existsSync(full)) continue;
    const buffer = NodeFS.readFileSync(full);
    if (buffer.includes(0)) continue;
    const text = buffer.toString("utf8");
    const next = rebrand(path, text);
    if (next === text) continue;
    changed.push(path);
    if (!check) NodeFS.writeFileSync(full, next);
  }
  if (!check) {
    if (NodeFS.existsSync(overlay)) NodeFS.cpSync(overlay, root, { recursive: true });
    for (const path of REMOVED) NodeFS.rmSync(NodePath.join(root, path), { force: true });
    regenerateTranslations();
    NodeChildProcess.execFileSync(
      "vp",
      ["fmt", "--no-error-on-unmatched-pattern", ...changed, ...translationFiles()],
      {
        cwd: root,
        stdio: "inherit",
      },
    );
  }
  console.log(`${check ? "Would change" : "Changed"} ${changed.length} files`);
  if (check && changed.length > 0) {
    for (const path of changed) console.log(`  ${path}`);
    process.exit(1);
  }
}

function translationFiles() {
  return I18N_APPS.flatMap((app) =>
    NodeChildProcess.execFileSync(
      "git",
      ["ls-files", "--", NodePath.join(app, "src", "i18n", "translations")],
      {
        cwd: root,
        encoding: "utf8",
      },
    )
      .split("\n")
      .filter(Boolean),
  );
}

// `gt generate` keys copy by its text, so renamed copy gets new keys and loses its translations.
function regenerateTranslations() {
  const brand = (value) => JSON.parse(rebrand("", JSON.stringify(value)));
  // Copy renamed only in the CLI files (`t3` -> `ideavo`) shares keys across files, so try it too.
  const brandCli = (value) => JSON.parse(CLI_COMMAND(JSON.stringify(brand(value))));
  // Translations join words differently, such as German `t3-Befehl`.
  const brandCliTranslation = (value) =>
    JSON.parse(JSON.stringify(brand(value)).replace(/(?<![./~\w-])t3(?![\w./@])/gu, "ideavo"));
  for (const app of I18N_APPS) {
    const dir = translationsDir(app);
    if (!NodeFS.existsSync(NodePath.join(dir, "en.json"))) continue;
    const languages = translationFiles()
      .filter((path) => path.startsWith(`${app}/`))
      .map((path) => path.slice(path.lastIndexOf("/") + 1))
      .filter((file) => file !== "en.json");
    const before = readJson(NodePath.join(dir, "en.json"));
    // A renamed string's new English text is its old text rebranded; match keys on that.
    const keyByText = new Map();
    for (const [variant, translate] of [
      [brandCli, brandCliTranslation],
      [brand, brand],
    ]) {
      for (const [key, value] of Object.entries(before)) {
        keyByText.set(JSON.stringify(variant(value)), { key, translate });
      }
    }
    const previous = Object.fromEntries(
      languages.map((file) => [file, readJson(NodePath.join(dir, file))]),
    );
    NodeChildProcess.execFileSync("npx", ["gt", "generate"], {
      cwd: NodePath.join(root, app),
      stdio: "ignore",
    });
    const after = readJson(NodePath.join(dir, "en.json"));
    for (const file of languages) {
      const translations = readJson(NodePath.join(dir, file));
      for (const [key, value] of Object.entries(after)) {
        if (key in before) continue;
        const match = keyByText.get(JSON.stringify(value));
        if (match && match.key in previous[file]) {
          translations[key] = match.translate(previous[file][match.key]);
        }
      }
      NodeFS.writeFileSync(NodePath.join(dir, file), `${JSON.stringify(translations, null, 2)}\n`);
    }
  }
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) main();
