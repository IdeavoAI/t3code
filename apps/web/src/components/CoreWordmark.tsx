import { cn } from "~/lib/utils";

export function CoreWordmark(props: { readonly className?: string; readonly inverted?: boolean }) {
  return (
    <span
      className={cn(
        "shrink-0 text-sm font-semibold leading-none tracking-tight",
        props.inverted ? "text-white" : "text-foreground",
        props.className,
      )}
    >
      {"Core"}
    </span>
  );
}
