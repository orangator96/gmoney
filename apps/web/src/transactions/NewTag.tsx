import { useContext } from "react";
import { Badge } from "../ui/badge.tsx";
import { cn } from "../ui/cn.ts";
import { NewRowsContext } from "./newRows.ts";

export function NewTag({ id, className }: { id: string; className?: string }) {
  if (!useContext(NewRowsContext).has(id)) return null;
  return <Badge className={cn("tw:flex-none tw:bg-sidebar-accent tw:text-sidebar-accent-foreground", className)}>New</Badge>;
}
