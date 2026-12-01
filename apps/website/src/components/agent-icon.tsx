import { cva } from "class-variance-authority";

import auggieIcon from "../assets/agents/auggie.svg?no-inline";
import clineIcon from "../assets/agents/cline.svg?no-inline";
import ampIcon from "../assets/agents/amp.svg?no-inline";
import agyIcon from "../assets/agents/agy.svg?no-inline";
import claudeCodeIcon from "../assets/agents/claude-code.svg?no-inline";
import codexIcon from "../assets/agents/codex.svg?no-inline";
import copilotIcon from "../assets/agents/copilot.svg?no-inline";
import cursorIcon from "../assets/agents/cursor.svg?no-inline";
import dimIcon from "../assets/agents/dim.svg?no-inline";
import droidIcon from "../assets/agents/droid.svg?no-inline";
import dshIcon from "../assets/agents/dsh.svg?no-inline";
import geminiCliIcon from "../assets/agents/gemini-cli.svg?no-inline";
import gooseIcon from "../assets/agents/goose.svg?no-inline";
import grokIcon from "../assets/agents/grok.svg?no-inline";
import kiloIcon from "../assets/agents/kilo.svg?no-inline";
import kimiIcon from "../assets/agents/kimi.svg?no-inline";
import opencodeIcon from "../assets/agents/opencode.svg?no-inline";
import piIcon from "../assets/agents/pi.svg?no-inline";
import qoderIcon from "../assets/agents/qoder.svg?no-inline";
import qwenCodeIcon from "../assets/agents/qwen-code.svg?no-inline";
import zcodeIcon from "../assets/agents/zcode.svg?no-inline";
import { cn } from "../lib/utils.ts";

interface IconEntry {
  readonly src: string;
  /** Monochrome marks drawn in black need inversion on dark docs surfaces. */
  readonly monochrome?: boolean;
  /** Mixed color + dark-stroke marks (like Kimi) keep their original colors over a light pill on dark docs surfaces. */
  readonly lightSurfaceInDark?: boolean;
}

const ICONS: Readonly<Record<string, IconEntry>> = {
  auggie: { src: auggieIcon, monochrome: true },
  agy: { src: agyIcon },
  amp: { src: ampIcon },
  cline: { src: clineIcon, monochrome: true },
  "claude-code": { src: claudeCodeIcon },
  codex: { src: codexIcon },
  copilot: { src: copilotIcon, monochrome: true },
  cursor: { src: cursorIcon, monochrome: true },
  dim: { src: dimIcon },
  droid: { src: droidIcon },
  dsh: { src: dshIcon },
  "gemini-cli": { src: geminiCliIcon },
  goose: { src: gooseIcon, monochrome: true },
  grok: { src: grokIcon, monochrome: true },
  kilo: { src: kiloIcon },
  kimi: { src: kimiIcon, lightSurfaceInDark: true },
  opencode: { src: opencodeIcon, monochrome: true },
  pi: { src: piIcon },
  qoder: { src: qoderIcon },
  "qwen-code": { src: qwenCodeIcon },
  zcode: { src: zcodeIcon, monochrome: true }
};

const iconBox = cva(
  "inline-flex shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/70",
  {
    variants: {
      size: {
        sm: "size-6 rounded-md",
        md: "size-7",
        lg: "size-9 rounded-[10px]"
      }
    },
    defaultVariants: { size: "md" }
  }
);

const iconImage = cva("object-contain", {
  variants: {
    size: {
      sm: "size-3.5",
      md: "size-4",
      lg: "size-5"
    }
  },
  defaultVariants: { size: "md" }
});

export function AgentIcon({
  id,
  size = "md",
  framed = true,
  className
}: {
  readonly id: string;
  readonly size?: "sm" | "md" | "lg";
  readonly framed?: boolean;
  readonly className?: string;
}) {
  const entry = ICONS[id];
  if (!entry) {
    return null;
  }
  const img = (
    <img
      src={entry.src}
      alt=""
      aria-hidden="true"
      decoding="async"
      className={cn(iconImage({ size }), entry.monochrome && "in-[html.dark]:invert", !framed && className)}
    />
  );
  if (!framed) {
    return img;
  }
  return (
    <span className={cn(iconBox({ size }), entry.lightSurfaceInDark && "in-[html.dark]:bg-paper/90", className)}>
      {img}
    </span>
  );
}
