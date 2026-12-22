/**
 * What you may do in the open household, for hiding what the server would refuse anyway. View only hides the main ways
 * to change things; owner-only things are hidden from everyone else. App provides it; on its own a screen acts as for
 * an owner.
 */
import { createContext, useContext } from "react";
import type { MemberRole } from "./api.ts";

export const RoleContext = createContext<MemberRole>("owner");
export const useCanEdit = () => useContext(RoleContext) !== "view-only";
export const useIsOwner = () => useContext(RoleContext) === "owner";
