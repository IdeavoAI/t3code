import { cn } from "~/lib/utils";
import coreBrand from "./core-brand.svg";
import "./CoreWordmark.css";

export function CoreWordmark(props: { readonly className?: string; readonly inverted?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold leading-none tracking-tight",
        props.inverted ? "text-white" : "text-foreground",
        props.className,
      )}
    >
      <CoreMark inverted={props.inverted} className="size-[1.3em]" />
      {"Core"}
    </span>
  );
}

export function CoreMark(props: {
  readonly className?: string | undefined;
  readonly inverted?: boolean | undefined;
}) {
  return (
    <svg
      aria-hidden
      data-core-mark=""
      data-inverted={props.inverted || undefined}
      className={props.className}
    >
      <use href={`${coreBrand}#core-mark`} />
    </svg>
  );
}
