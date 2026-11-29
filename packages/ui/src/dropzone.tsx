import { Trans, useLingui } from "@lingui/react/macro";
import { LoaderCircle, type LucideIcon, X } from "lucide-react";
import { type ChangeEvent, type DragEvent, type ReactNode, useState } from "react";
import { cn } from "./class-names.ts";
import { formatBytes } from "./format.ts";

export type DropzoneFile = { name: string; size?: number };

export function Dropzone({
  id,
  accept,
  title,
  hint,
  icon: Icon,
  file,
  isRequired,
  isPending,
  isDisabled,
  ariaLabel,
  onFile,
  onClear,
}: {
  id: string;
  accept: string;
  title: ReactNode;
  hint?: ReactNode;
  icon: LucideIcon;
  file?: DropzoneFile | null;
  isRequired?: boolean;
  isPending?: boolean;
  isDisabled?: boolean;
  ariaLabel?: string;
  onFile: (file: File) => void;
  onClear?: () => void;
}) {
  const { t } = useLingui();
  const [isDragging, setIsDragging] = useState(false);
  const [rejected, setRejected] = useState<string | null>(null);
  const isInactive = isDisabled === true || isPending === true;

  function receive(candidate: File | undefined) {
    if (!candidate) {
      return;
    }
    const name = candidate.name.toLowerCase();
    const type = candidate.type.toLowerCase();
    const isAccepted = accept.split(",").some((rule) => {
      const pattern = rule.trim().toLowerCase();
      if (pattern.startsWith(".")) {
        return name.endsWith(pattern);
      }
      if (pattern.endsWith("/*")) {
        return type.startsWith(pattern.slice(0, -1));
      }
      return type === pattern;
    });
    if (!isAccepted) {
      const extensions = accept
        .split(",")
        .filter((rule) => rule.startsWith("."))
        .join(", ");
      setRejected(t`${candidate.name} is not an accepted file. Accepted: ${extensions}`);
      return;
    }
    setRejected(null);
    onFile(candidate);
  }

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    receive(chosen);
  }

  function drop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (isInactive) {
      return;
    }
    receive(event.dataTransfer.files[0]);
  }

  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor={id}
        onDragOver={(event) => event.preventDefault()}
        onDragEnter={() => setIsDragging(!isInactive)}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setIsDragging(false);
          }
        }}
        onDrop={drop}
        className={cn(
          "blueprint flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-8 text-center transition-colors motion-reduce:transition-none hover:border-ring/60 has-focus-visible:ring-2 has-focus-visible:ring-ring",
          isDragging && "border-ring bg-ring/10",
          rejected && "border-destructive",
          isInactive && "cursor-not-allowed opacity-60",
        )}
      >
        <span className="flex size-10 items-center justify-center rounded-full border border-ring/30 bg-ring/10">
          {isPending ? (
            <LoaderCircle aria-hidden="true" className="size-5 animate-spin text-ring motion-reduce:animate-none" />
          ) : (
            <Icon aria-hidden="true" className="size-5 text-ring" />
          )}
        </span>
        {file ? (
          <span className="font-medium text-sm">
            {file.name}
            {file.size !== undefined && (
              <span className="font-normal text-muted-foreground"> ({formatBytes(file.size)})</span>
            )}
          </span>
        ) : (
          <span className="font-medium text-sm">{title}</span>
        )}
        {hint && <span className="text-muted-foreground text-xs">{hint}</span>}
        <input
          id={id}
          type="file"
          accept={accept}
          required={isRequired && !file}
          disabled={isInactive}
          aria-label={ariaLabel}
          className="sr-only"
          onChange={pick}
        />
      </label>
      {rejected && (
        <p role="alert" className="text-destructive text-sm">
          {rejected}
        </p>
      )}
      {file && onClear && (
        <button
          type="button"
          disabled={isInactive}
          onClick={onClear}
          className="inline-flex cursor-pointer items-center gap-1 self-start rounded text-muted-foreground text-xs underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
        >
          <X aria-hidden="true" className="size-3" />
          <Trans>Remove file</Trans>
        </button>
      )}
    </div>
  );
}
