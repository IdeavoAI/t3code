import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentThreadShells } from "~/state/threads";
import "./CoreHeaderArt.css";
import baseDark from "./core-header-base-dark.png";
import baseLight from "./core-header-base-light.png";
import glowDark from "./core-header-glow-dark.png";
import glowLight from "./core-header-glow-light.png";

const WORKING_STATUSES: ReadonlySet<string> = new Set(["preparing", "starting", "running"]);

const coreWorkingAtom = Atom.make((get) => {
  const environmentId = get(localEnvironmentIdAtom);
  if (environmentId === null) return false;
  return get(environmentThreadShells.environmentThreadsAtom(environmentId)).some((thread) =>
    WORKING_STATUSES.has(thread.status),
  );
}).pipe(Atom.withLabel("core-header-working"));

export function CoreHeaderArt() {
  const working = useAtomValue(coreWorkingAtom);
  return (
    <div
      aria-hidden
      data-core-header-art=""
      data-working={working || undefined}
      className="sidebar-stage-backdrop pointer-events-none absolute inset-x-0 top-0 z-0 h-20 select-none overflow-hidden"
    >
      <div data-core-header-layer="base">
        <img src={baseLight} alt="" width={640} height={80} className="dark:hidden" />
        <img src={baseDark} alt="" width={640} height={80} className="hidden dark:block" />
      </div>
      <div data-core-header-layer="glow">
        <img src={glowLight} alt="" width={640} height={80} className="dark:hidden" />
        <img src={glowDark} alt="" width={640} height={80} className="hidden dark:block" />
      </div>
    </div>
  );
}
