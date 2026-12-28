import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentThreadShells } from "~/state/threads";
import coreBrand from "../core-brand.svg";
import "./CoreHeaderArt.css";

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
      <div data-core-header-layer="plate">
        <svg data-core-header-layer="lines" width={840} height={80}>
          <use href={`${coreBrand}#core-lines`} />
        </svg>
      </div>
    </div>
  );
}
