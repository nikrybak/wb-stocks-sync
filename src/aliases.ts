import { registerHooks } from "node:module";
import { extname } from "node:path";

const ALIAS = "~/";
const SOURCE_ROOT = new URL("./", import.meta.url);
const INDEX = "index.ts";

function isRelative(specifier: string): boolean {
  return specifier === "." || specifier.startsWith("./") || specifier.startsWith("../");
}

function toIndex(path: string): string {
  return path.endsWith("/") ? `${path}${INDEX}` : `${path}/${INDEX}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(ALIAS)) {
      return nextResolve(new URL(toIndex(specifier.slice(ALIAS.length)), SOURCE_ROOT).href, context);
    }
    if (isRelative(specifier) && extname(specifier) === "") return nextResolve(toIndex(specifier), context);
    return nextResolve(specifier, context);
  },
});
