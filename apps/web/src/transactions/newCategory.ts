import type { NewCategory } from "../categoryPaths.ts";
import type { Batch } from "./types.ts";

type Exec = Parameters<Parameters<Batch>[0]>[0];

/**
 * Makes the new categories a split's parts named, inside the split's own action, so one undo takes both back. Parts
 * that name the same one, or share a new parent, make it once.
 */
export function categoryMaker(exec: Exec) {
  const made = new Map<string, string>();
  return async (create: NewCategory): Promise<string> => {
    const parentKey = `${create.parentId}|${create.newParent?.toLowerCase() ?? ""}`;
    const key = `${parentKey}|${create.name.toLowerCase()}`;
    if (!made.has(key)) {
      const parentId = create.newParent ? (made.get(parentKey) ?? (await exec({ type: "createCategory", parentId: create.parentId, name: create.newParent })).id) : create.parentId;
      if (create.newParent) made.set(parentKey, parentId!);
      made.set(key, (await exec({ type: "createCategory", parentId, name: create.name })).id);
    }
    return made.get(key)!;
  };
}
