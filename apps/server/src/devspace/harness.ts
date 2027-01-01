import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { CLAUDE_INSTANCE, CODEX_INSTANCE, type DevspaceConfig, isRecord } from "./config.ts";
import { markLazyProviderInit } from "./processEnv.ts";
import { devspaceAppName } from "@t3tools/shared/devspaceBrand";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export type NativeCall = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

export class HarnessError extends Error {}

const str = { type: "string", minLength: 1 };

export const HARNESS_TOOLS = [
  {
    name: "list_threads",
    description:
      "List " + devspaceAppName() + " threads, optionally for one project id or workspace path.",
    inputSchema: {
      type: "object",
      properties: {
        project: { ...str, description: "Project id or path inside the shared workspaces folder." },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        cursor: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_thread",
    description:
      "Create a " +
      devspaceAppName() +
      " thread and optionally send its first prompt. Git projects use a separate worktree by default. Call this tool multiple times to start parallel threads.",
    inputSchema: {
      type: "object",
      properties: {
        project: { ...str, description: "Project id or path inside the shared workspaces folder." },
        prompt: { ...str, maxLength: 120000 },
        title: { ...str, maxLength: 200 },
        provider: {
          ...str,
          description:
            "Provider instance id. In pooled mode, claude or codex selects the DevSpace default subscription.",
        },
        model: str,
        worktree: {
          anyOf: [{ type: "boolean" }, str],
          description:
            "true: new git worktree from the current HEAD. A string: new worktree based on that branch, tag, or commit. false: use the project folder. Defaults to true for git repositories with a commit.",
        },
        branch: { ...str, description: "Name of the new branch for this thread's worktree." },
        existingWorktree: {
          ...str,
          description: "Absolute path of an existing worktree of this project to reuse.",
        },
        clientRequestId: { ...str, maxLength: 256 },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "send_prompt",
    description: "Send a follow-up prompt to an existing " + devspaceAppName() + " thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: str,
        prompt: { ...str, maxLength: 120000 },
        mode: { type: "string", enum: ["queue", "auto", "steer"] },
        clientRequestId: { ...str, maxLength: 256 },
      },
      required: ["threadId", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "get_thread_status",
    description: "Get a " + devspaceAppName() + " thread's status, worktree, branch, and messages.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: str,
        messages: { type: "integer", minimum: 1, maximum: 100 },
        afterPosition: { type: "integer", minimum: -1 },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

function required(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HarnessError(name + " must be a non-empty string.");
  }
  return value;
}

function optional(args: Record<string, unknown>, name: string): string | undefined {
  return args[name] === undefined ? undefined : required(args, name);
}

function integer(args: Record<string, unknown>, name: string, min: number, max: number) {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new HarnessError(name + " must be an integer from " + min + " to " + max + ".");
  }
  return value;
}

export function isInside(root: string, path: string): boolean {
  const relative = NodePath.relative(root, path);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(".." + NodePath.sep) &&
      !NodePath.isAbsolute(relative))
  );
}

function real(path: string): string | undefined {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return undefined;
  }
}

function resolveWorkspacePath(config: DevspaceConfig, path: string, allowWorktree = false): string {
  const root = real(config.workspacesDir);
  if (!root) throw new HarnessError("The DevSpace workspaces folder does not exist.");
  const resolved = real(NodePath.resolve(root, path));
  if (!resolved) throw new HarnessError("The project folder does not exist.");
  const worktrees = real(NodePath.join(config.baseDir, "worktrees"));
  const inWorktree = allowWorktree && worktrees !== undefined && isInside(worktrees, resolved);
  const data = real(config.baseDir);
  if (!inWorktree) {
    if (!isInside(root, resolved)) {
      throw new HarnessError("The project must be inside the DevSpace workspaces folder.");
    }
    if (data !== undefined && isInside(data, resolved)) {
      throw new HarnessError(
        "The " + devspaceAppName() + " data folder cannot be used as a project.",
      );
    }
  }
  if (!NodeFS.statSync(resolved).isDirectory()) {
    throw new HarnessError("The project path must be a folder.");
  }
  return resolved;
}

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFile("git", ["-C", cwd, ...args], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

interface ProjectInfo {
  readonly id: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection?: unknown;
}

function asProject(value: unknown): ProjectInfo | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.workspaceRoot !== "string") {
    return undefined;
  }
  return {
    id: value.id,
    workspaceRoot: value.workspaceRoot,
    defaultModelSelection: value.defaultModelSelection,
  };
}

function validBranch(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 200 &&
    value !== "@" &&
    !value.startsWith("-") &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.endsWith(".") &&
    !value.endsWith(".lock") &&
    !value.includes("..") &&
    !value.includes("@{") &&
    !value.includes("//") &&
    !/[\s~^:?*[\\\u0000-\u001f\u007f]/.test(value)
  );
}

function pooledSelection(provider?: string, model?: string) {
  const preferred = process.env.DEVSPACE_DEFAULT_PROVIDER?.trim() || "claude";
  const selected = provider ?? preferred;
  const instanceId =
    selected === "claude" || selected === "claudeAgent"
      ? CLAUDE_INSTANCE
      : selected === "codex"
        ? CODEX_INSTANCE
        : selected;
  if (instanceId !== CLAUDE_INSTANCE && instanceId !== CODEX_INSTANCE) {
    if (model !== undefined) return { instanceId, model };
    throw new HarnessError("model is required for this provider.");
  }
  return {
    instanceId,
    model:
      model ??
      (instanceId === CLAUDE_INSTANCE
        ? process.env.DEVSPACE_CLAUDE_MODEL?.trim() || "claude-opus-5-6"
        : process.env.DEVSPACE_CODEX_MODEL?.trim() || DEFAULT_MODEL),
  };
}

export function createHarness(options: {
  readonly config: DevspaceConfig;
  readonly call: NativeCall;
}) {
  const { config, call } = options;
  let registration: Promise<unknown> = Promise.resolve();
  const reservedBranches = new Set<string>();

  const projects = async (): Promise<ProjectInfo[]> => {
    const all: ProjectInfo[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page = await call("t3_project_list", { cursor, limit: 100 });
      if (!isRecord(page) || !Array.isArray(page.projects)) {
        throw new HarnessError(devspaceAppName() + " returned an unexpected project list.");
      }
      for (const item of page.projects) {
        const project = asProject(item);
        if (project) all.push(project);
      }
      cursor = typeof page.nextCursor === "number" ? page.nextCursor : null;
    }
    return all;
  };

  const allowed = (project: ProjectInfo): boolean => {
    try {
      resolveWorkspacePath(config, project.workspaceRoot);
      return true;
    } catch {
      return false;
    }
  };

  const findProject = (all: ProjectInfo[], input: string): ProjectInfo | undefined => {
    const byId = all.find((project) => project.id === input);
    if (byId) {
      resolveWorkspacePath(config, byId.workspaceRoot);
      return byId;
    }
    const path = resolveWorkspacePath(config, input);
    return all.find((project) => real(project.workspaceRoot) === path);
  };

  const resolveProject = (input: string): Promise<ProjectInfo> => {
    const run = async () => {
      const existing = findProject(await projects(), input);
      if (existing) return existing;
      const path = resolveWorkspacePath(config, input);
      const created = asProject(
        await call("t3_project_create", {
          title: NodePath.basename(path) || path,
          workspaceRoot: path,
        }),
      );
      if (!created) throw new HarnessError(devspaceAppName() + " returned an unexpected project.");
      return created;
    };
    const result = registration.then(run, run);
    registration = result.catch(() => undefined);
    return result;
  };

  const readThread = async (threadId: string, limit: number, afterPosition?: number) => {
    const result = await call("t3_thread_read", {
      threadId,
      view: "messages",
      limit,
      runLimit: 1,
      ...(afterPosition === undefined ? {} : { afterPosition }),
    });
    if (!isRecord(result) || !isRecord(result.thread)) {
      throw new HarnessError(devspaceAppName() + " returned an unexpected thread.");
    }
    const projectId = result.thread.projectId;
    const project = (await projects()).find((item) => item.id === projectId);
    if (!project || !allowed(project)) {
      throw new HarnessError("The thread is not in the DevSpace workspaces folder.");
    }
    return result;
  };

  const listThreads = async (args: Record<string, unknown>) => {
    const limit = integer(args, "limit", 1, 100) ?? 50;
    const cursor = integer(args, "cursor", 0, Number.MAX_SAFE_INTEGER) ?? 0;
    const projectInput = optional(args, "project");
    const all = await projects();
    let filter: Record<string, unknown> = { allProjects: true };
    if (projectInput !== undefined) {
      const project = findProject(all, projectInput);
      if (!project) return { threads: [], nextCursor: null, total: 0 };
      filter = { projectId: project.id };
    }
    const page = await call("t3_thread_list", { ...filter, limit, cursor });
    if (!isRecord(page) || !Array.isArray(page.threads)) {
      throw new HarnessError(devspaceAppName() + " returned an unexpected thread list.");
    }
    const permitted = new Set(all.filter(allowed).map((project) => project.id));
    const threads = page.threads.filter(
      (thread) =>
        isRecord(thread) && typeof thread.projectId === "string" && permitted.has(thread.projectId),
    );
    return {
      threads,
      nextCursor: page.nextCursor ?? null,
      total: page.total,
    };
  };

  const modelSelection = (args: Record<string, unknown>) => {
    const provider = optional(args, "provider");
    const model = optional(args, "model");
    if (provider === undefined && model === undefined) return undefined;
    if (config.mode === "pooled") return pooledSelection(provider, model);
    if (provider === undefined || model === undefined) {
      throw new HarnessError("provider and model must be passed together in personal mode.");
    }
    return { instanceId: provider, model };
  };

  const createThread = async (args: Record<string, unknown>) => {
    const projectInput = required(args, "project");
    const prompt = optional(args, "prompt");
    const requestedTitle = optional(args, "title");
    const branch = optional(args, "branch");
    const existingWorktree = optional(args, "existingWorktree");
    const clientRequestId = optional(args, "clientRequestId");
    const worktree = args.worktree;
    const selection = modelSelection(args);
    if (
      worktree !== undefined &&
      typeof worktree !== "boolean" &&
      (typeof worktree !== "string" || worktree.trim() === "")
    ) {
      throw new HarnessError("worktree must be a boolean or a base branch, tag, or commit.");
    }
    if (branch !== undefined && !validBranch(branch)) {
      throw new HarnessError("branch is not a valid git branch name.");
    }
    if (
      typeof worktree === "string" &&
      (worktree.startsWith("-") || /[\s\u0000-\u001f]/.test(worktree))
    ) {
      throw new HarnessError("worktree is not a valid base ref.");
    }
    if (worktree === false && branch !== undefined) {
      throw new HarnessError("branch requires a worktree; remove worktree: false.");
    }
    if (existingWorktree !== undefined && (worktree !== undefined || branch !== undefined)) {
      throw new HarnessError("existingWorktree cannot be combined with worktree or branch.");
    }

    const project = await resolveProject(projectInput);
    const root = resolveWorkspacePath(config, project.workspaceRoot);
    let workspaceStrategy: Record<string, unknown> = { type: "root" };
    let branchKey: string | undefined;

    if (existingWorktree !== undefined) {
      if (!NodePath.isAbsolute(existingWorktree)) {
        throw new HarnessError("existingWorktree must be an absolute path.");
      }
      const path = resolveWorkspacePath(config, existingWorktree, true);
      const listing = await git(root, ["worktree", "list", "--porcelain"]);
      const entries = (listing ?? "").split("\n\n").map((block) => block.split("\n"));
      const entry = entries.find((lines) => {
        const line = lines.find((item) => item.startsWith("worktree "));
        return line !== undefined && real(line.slice("worktree ".length)) === path;
      });
      if (!entry) throw new HarnessError("existingWorktree does not belong to this project.");
      const branchLine = entry.find((line) => line.startsWith("branch refs/heads/"));
      workspaceStrategy = {
        type: "existing_worktree",
        worktreePath: path,
        ...(branchLine ? { branch: branchLine.slice("branch refs/heads/".length) } : {}),
      };
    } else {
      const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
      const useWorktree = worktree === undefined ? head !== undefined : worktree !== false;
      if (useWorktree) {
        if (head === undefined) {
          throw new HarnessError("A worktree requires a git repository with at least one commit.");
        }
        const baseRef = typeof worktree === "string" ? worktree : head;
        const commit = await git(root, [
          "rev-parse",
          "--verify",
          "--quiet",
          "--end-of-options",
          baseRef + "^{commit}",
        ]);
        if (commit === undefined) {
          throw new HarnessError("The requested worktree base was not found.");
        }
        const suffix = clientRequestId
          ? NodeCrypto.createHash("sha256")
              .update(project.id + "\u0000" + clientRequestId)
              .digest("hex")
              .slice(0, 12)
          : NodeCrypto.randomUUID().slice(0, 12);
        const newBranch = branch ?? "g3/" + suffix;
        if (!clientRequestId) {
          const common = await git(root, [
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ]);
          const key = (common ?? root) + "\u0000" + newBranch;
          if (reservedBranches.has(key)) {
            throw new HarnessError(
              "Branch " + newBranch + " is already being used by another thread.",
            );
          }
          reservedBranches.add(key);
          branchKey = key;
          const exists = await git(root, ["show-ref", "--verify", "refs/heads/" + newBranch]);
          if (exists !== undefined) {
            reservedBranches.delete(key);
            throw new HarnessError(
              "Branch " + newBranch + " already exists. Choose another branch.",
            );
          }
        }
        workspaceStrategy = {
          type: "worktree",
          baseRef: typeof worktree === "string" ? worktree : commit,
          branch: newBranch,
          startFromOrigin: false,
        };
      }
    }

    try {
      const launchSelection =
        selection ??
        (config.mode === "pooled" && !project.defaultModelSelection
          ? pooledSelection()
          : undefined);
      const title =
        requestedTitle ??
        (prompt ? (prompt.trim().split(/\r?\n/, 1)[0] ?? "").slice(0, 100) : "New thread");
      const launched = await call("t3_thread_launch", {
        projectId: project.id,
        title,
        ...(prompt === undefined ? {} : { message: prompt }),
        ...(launchSelection === undefined ? {} : { modelSelection: launchSelection }),
        ...(config.mcpAccess === "read-only" ? {} : { runtimeMode: config.mcpAccess }),
        workspaceStrategy,
        ...(clientRequestId === undefined ? {} : { clientRequestId }),
      });
      if (!isRecord(launched)) {
        throw new HarnessError(devspaceAppName() + " returned an unexpected launch result.");
      }
      return {
        ...launched,
        workspace:
          workspaceStrategy.type === "root" ? { type: "root", path: root } : workspaceStrategy,
      };
    } finally {
      if (branchKey !== undefined) reservedBranches.delete(branchKey);
    }
  };

  return async (name: string, input: unknown): Promise<unknown> => {
    const tool = HARNESS_TOOLS.find((item) => item.name === name);
    if (!tool) throw new HarnessError("Unknown tool: " + name);
    const args = input === undefined ? {} : input;
    if (!isRecord(args)) throw new HarnessError("Tool arguments must be an object.");
    const properties: Record<string, unknown> = tool.inputSchema.properties;
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(properties, key)) throw new HarnessError("Unknown argument: " + key);
    }
    if (config.mcpAccess === "read-only" && (name === "create_thread" || name === "send_prompt")) {
      throw new HarnessError("This " + devspaceAppName() + " harness is read-only.");
    }
    switch (name) {
      case "list_threads":
        return listThreads(args);
      case "create_thread":
        markLazyProviderInit();
        return createThread(args);
      case "send_prompt": {
        markLazyProviderInit();
        const threadId = required(args, "threadId");
        const prompt = required(args, "prompt");
        const mode = optional(args, "mode") ?? "queue";
        if (!["queue", "auto", "steer"].includes(mode)) {
          throw new HarnessError("mode must be queue, auto, or steer.");
        }
        const clientRequestId = optional(args, "clientRequestId");
        await readThread(threadId, 1);
        return call("t3_thread_send", {
          threadId,
          message: prompt,
          mode,
          ...(clientRequestId === undefined ? {} : { clientRequestId }),
        });
      }
      case "get_thread_status": {
        const threadId = required(args, "threadId");
        const messages = integer(args, "messages", 1, 100) ?? 10;
        const after = integer(args, "afterPosition", -1, Number.MAX_SAFE_INTEGER);
        return readThread(threadId, messages, after);
      }
      default:
        throw new HarnessError("Unknown tool: " + name);
    }
  };
}
