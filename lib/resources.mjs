import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { isInside } from "./paths.mjs";
import { assertId, readStoreSnapshot, storeError, workspaceRoot } from "./store.mjs";
import { overWeb } from "./web-request.mjs";

export function validateResource(ref) {
  if (!ref || typeof ref !== "object" || Array.isArray(ref))
    throw storeError(400, "Expected resource reference.");
  assertId(ref.rootId);
  if (
    typeof ref.path !== "string" ||
    ref.path.length > 4096 ||
    !ref.path ||
    ref.path.includes("\\") ||
    ref.path.includes("\0") ||
    path.posix.isAbsolute(ref.path) ||
    /^[a-z]:/i.test(ref.path)
  )
    throw storeError(400, "Invalid resource path.");
  // References are unencoded path segments. Encoded traversal is rejected too,
  // so adapters cannot accidentally turn a safe-looking reference into ../.
  let decoded;
  try {
    decoded = decodeURIComponent(ref.path);
  } catch {
    throw storeError(400, "Invalid resource encoding.");
  }
  for (const candidate of [ref.path, decoded])
    if (
      candidate.split("/").some((part) => !part || part.startsWith(".")) ||
      candidate.includes("\\") ||
      candidate.includes("\0")
    )
      throw storeError(403, "Resource path is unsafe.");
  return ref;
}
export function validateResourceRoots(roots) {
  if (
    !roots ||
    typeof roots !== "object" ||
    Array.isArray(roots) ||
    Object.keys(roots).length > 100
  )
    throw storeError(400, "Invalid resource roots.");
  for (const [id, root] of Object.entries(roots)) {
    assertId(id);
    if (
      !root ||
      typeof root.path !== "string" ||
      !root.path ||
      root.path.length > 4096 ||
      root.path.includes("\\") ||
      root.path.includes("\0") ||
      path.isAbsolute(root.path) ||
      /^[a-z]:/i.test(root.path)
    )
      throw storeError(400, "Resource roots must be workspace-relative paths.");
  }
  return roots;
}
export function resourceUrl(ref) {
  validateResource(ref);
  return `/resources/${encodeURIComponent(ref.rootId)}/${ref.path.split("/").map(encodeURIComponent).join("/")}`;
}
const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
// Which folders a project shows is decided on this computer, with the Tinka command. A web
// request may use the registered folders; it never adds, changes or replaces one.
export function checkRootsOverWeb(config, before, after) {
  if (!overWeb() || isDeepStrictEqual(before, after)) return;
  const shell = (value) => `'${value.replace(/'/g, "'\\''")}'`;
  throw storeError(
    403,
    `Folders cannot be registered over the web. Register the folder with the Tinka command: node ${shell(path.join(appRoot, "cli.mjs"))} tools call workspace.update --config ${shell(config.configPath)} --json '{"patch":{"resourceRoots":{"NAME":{"path":"PATH_FROM_WORKSPACE_METADATA"}}}}'`,
  );
}
export async function validateRootLocations(config, roots) {
  validateResourceRoots(roots);
  const metadataRoot = workspaceRoot(config);
  let actualMetadata = metadataRoot;
  try {
    actualMetadata = await realpath(metadataRoot);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const root of Object.values(roots)) {
    const lexical = path.resolve(metadataRoot, root.path);
    let actual = lexical;
    try {
      actual = await realpath(lexical);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (
      isInside(metadataRoot, lexical) ||
      isInside(actualMetadata, actual) ||
      isInside(appRoot, lexical) ||
      isInside(appRoot, actual)
    )
      throw storeError(
        403,
        "Resources must be outside application and workspace metadata directories.",
      );
  }
}
export async function resolveResource(config, ref) {
  validateResource(ref);
  // A plain read: it never waits for the workspace lock. A page can ask for hundreds of files at once.
  const resourceRoots = await readStoreSnapshot(config, (_root, state) => state?.metadata.resourceRoots);
  return resolveResourceFromMetadata(config, ref, resourceRoots);
}
// Callers already holding the workspace lock must use their locked metadata.
export async function resolveResourceFromMetadata(config, ref, resourceRoots) {
  validateResource(ref);
  const resource = await resolveNamedPath(config, ref.rootId, ref.path, resourceRoots);
  if (!(await stat(resource.path)).isFile())
    throw storeError(404, "Resource is not a file.");
  return { path: resource.path, rootPath: resource.rootPath };
}

// Discovery starts with a registered resource reference even if the attached
// file is gone. Only enumerate its literal directory, never a symlink alias.
export async function resolveResourceParentFromMetadata(config, ref, resourceRoots) {
  validateResource(ref);
  const resource = await resolveNamedPath(config, ref.rootId, path.posix.dirname(ref.path), resourceRoots);
  if (resource.path !== resource.lexicalPath || !(await stat(resource.path)).isDirectory())
    throw storeError(404, "Resource directory not found.");
  return resource.path;
}

async function resolveNamedPath(config, rootId, relative, resourceRoots) {
  const registered = resourceRoots?.[rootId];
  if (!registered) throw storeError(404, "Unknown resource root.");
  await validateRootLocations(config, { [rootId]: registered });
  const lexicalRoot = path.resolve(workspaceRoot(config), registered.path);
  let rootPath, lexicalPath, actual;
  try {
    rootPath = await realpath(lexicalRoot);
    lexicalPath = path.join(rootPath, relative);
    actual = await realpath(lexicalPath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR")
      throw storeError(404, "Resource not found.");
    throw error;
  }
  if (!isInside(rootPath, actual))
    throw storeError(403, "Resource symlink leaves registered root.");
  if (
    path
      .relative(rootPath, actual)
      .split(path.sep)
      .some((part) => part.startsWith("."))
  )
    throw storeError(403, "Hidden resources cannot be served through aliases.");
  if (
    isInside(await realpath(workspaceRoot(config)), actual) ||
    isInside(appRoot, actual)
  )
    throw storeError(
      403,
      "Application and workspace metadata files are private.",
    );
  return { path: actual, rootPath, lexicalPath };
}
