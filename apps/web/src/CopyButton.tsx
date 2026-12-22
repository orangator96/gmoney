import { useState } from "react";

/**
 * Puts `text` on the clipboard and says whether it got there. The clipboard API is only offered on secure pages, so on
 * plain HTTP this copies a hidden selection the old way.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* refused: try the old way */
  }
  const before = document.activeElement as HTMLElement | null;
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true;
  box.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(box);
  box.focus();
  box.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    box.remove();
    before?.focus();
  }
}

/** Selects what's on screen, so the keyboard can copy it. */
function select(el: Element | null) {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.focus();
    el.select();
  } else if (el) window.getSelection()?.selectAllChildren(el);
}

const keys = () => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘C" : "Ctrl+C");

/**
 * The app's one Copy button. It reads "Copied" only when the text is on the clipboard; when nothing can put it there,
 * it selects the text where it's shown (`shown`) and says which keys to press.
 */
export function CopyButton({ text, shown, className }: { text: string; shown: () => Element | null; className?: string }) {
  // Remembered with the text, so new text reads "Copy" again.
  const [result, setResult] = useState<{ text: string; copied: boolean } | null>(null);
  const state = result?.text === text ? result : null;
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        const copied = await copyText(text);
        if (!copied) select(shown());
        setResult({ text, copied });
      }}
    >
      {!state ? "Copy" : state.copied ? "Copied" : `Press ${keys()} to copy`}
    </button>
  );
}
