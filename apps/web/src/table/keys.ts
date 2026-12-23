/** A key a table's shortcuts leave alone: a chord, or one that belongs to a field, a popover or the focused button. */
export function notForTable(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const target = e.target as HTMLElement;
  if (target.closest('[role="dialog"]')) return true; // a filter popover has its own keys
  // Typing in a field is just typing; a focused checkbox still lets the shortcuts work.
  if (target.closest('input:not([type="checkbox"]):not([type="radio"]), select, textarea, [contenteditable]')) return true;
  return (e.key === "Enter" || e.key === " ") && !!target.closest("button, a"); // the focused button handles it
}
