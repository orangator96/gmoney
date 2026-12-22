import { createContext } from "react";

/** The rows Today said are new in investment accounts, which the lists tag "New" until the next visit. */
export const NewRowsContext = createContext<ReadonlySet<string>>(new Set());
