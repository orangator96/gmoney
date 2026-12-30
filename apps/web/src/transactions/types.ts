

/** `done`: the message afterwards, fixed or built from the command's result. `failed`: what a refusal or a lost connection is said under. */
export type Run = (cmd: Record<string, unknown>, done?: string | ((result: any) => string), failed?: string) => Promise<any>;
/** Several commands in a row, then one refresh: `exec` runs one command and returns its result. */
export type Batch = (work: (exec: (cmd: Record<string, unknown>) => Promise<any>) => Promise<void>, done?: string | (() => string)) => Promise<boolean>;
