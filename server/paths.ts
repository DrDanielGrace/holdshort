import { isAbsolute, join, resolve } from "node:path";

/** Runtime data directory. Tests can isolate all mutable local state with
 * HOLDSHORT_DATA_DIR; production/default remains ./data. */
export function dataDir(root: string): string {
  const v = process.env.HOLDSHORT_DATA_DIR;
  if (!v) return join(root, "data");
  return isAbsolute(v) ? v : resolve(root, v);
}
