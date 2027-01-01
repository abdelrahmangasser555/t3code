import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { DEFAULT_MODEL, DEFAULT_TEXT_GENERATION_MODEL } from "@t3tools/contracts/model";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import type { ManagedSettings } from "../policy/managedSettings.ts";
import {
  atomicWrite,
  CLAUDE_INSTANCE,
  CODEX_INSTANCE,
  type DevspaceConfig,
  isRecord,
  readDevspaceConfig,
  VIRTUAL_WORKSPACES,
} from "./config.ts";

const DEFAULT_DRIVERS = [
  "codex",
  "claudeAgent",
  "cursor",
  "fx",
  "opencode",
  "copilot",
  "antigravity",
  "kiro",
  "pi",
  "muse",
] as const;

const MANAGED = [CLAUDE_INSTANCE, CODEX_INSTANCE];

function publicProviderInstance<T extends { readonly driver: unknown }>(instance: T) {
  const value = instance as T & {
    readonly displayName?: string | undefined;
    readonly enabled?: boolean | undefined;
  };
  return {
    driver: value.driver,
    ...(value.displayName === undefined ? {} : { displayName: value.displayName }),
    enabled: value.enabled ?? true,
    config: {},
    environment: [],
  };
}

function publicMcpServer(url: string) {
  return {
    enabled: true,
    transport: { type: "http" as const, url, headers: [] },
  };
}

export function hideDevspaceSettings(settings: ServerSettings): ServerSettings {
  const config = readDevspaceConfig();
  if (!config) return settings;
  let next = settings;
  if (config.mode === "pooled") {
    const providerInstances: Record<string, unknown> = { ...settings.providerInstances };
    for (const id of MANAGED) {
      const instance = (settings.providerInstances as Record<string, { readonly driver: unknown }>)[
        id
      ];
      if (instance) providerInstances[id] = publicProviderInstance(instance);
    }
    next = { ...next, providerInstances } as ServerSettings;
  }
  if (next.mcpServers.devspace && config.mcpGatewayUrl) {
    next = {
      ...next,
      mcpServers: { ...next.mcpServers, devspace: publicMcpServer(config.mcpGatewayUrl) },
    };
  }
  return next;
}

function prepareProviderHomes(config: DevspaceConfig): void {
  for (const dir of [config.claudeHome, config.codexHome]) {
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const gateway = config.mcpGatewayUrl;
  const q = (value: string) => JSON.stringify(value);
  const codex = [
    'model_provider = "devspace"',
    'cli_auth_credentials_store = "file"',
    "",
    "[model_providers.devspace]",
    'name = "DevSpace"',
    `base_url = ${q(`${config.proxyUrl}/codex/v1`)}`,
    'wire_api = "responses"',
    'env_key = "DEVSPACE_CODEX_TOKEN"',
    "requires_openai_auth = false",
    "supports_websockets = false",
    "",
  ];
  codex.push(
    "[features]",
    "shell_snapshot = false",
    "",
    "[shell_environment_policy]",
    'exclude = ["DEVSPACE_CODEX_TOKEN", "DEVSPACE_TOKEN", "DEVSPACE_MCP_TOKEN"]',
    "",
  );
  if (gateway) {
    codex.push(
      "[mcp_servers.devspace]",
      `url = ${q(gateway)}`,
      'bearer_token_env_var = "DEVSPACE_CODEX_TOKEN"',
      "",
    );
  }
  atomicWrite(NodePath.join(config.codexHome, "config.toml"), codex.join("\n"));

  // Claude reads user MCP servers from .claude.json inside CLAUDE_CONFIG_DIR.
  const claudeStatePath = NodePath.join(config.claudeHome, ".claude.json");
  let state: Record<string, unknown> = {};
  if (NodeFS.existsSync(claudeStatePath)) {
    try {
      const parsed: unknown = JSON.parse(NodeFS.readFileSync(claudeStatePath, "utf8"));
      if (isRecord(parsed)) state = parsed;
    } catch {
      throw new Error("The managed Claude state file is not valid JSON.");
    }
  }
  const mcpServers = isRecord(state.mcpServers) ? { ...state.mcpServers } : {};
  delete mcpServers.devspace;
  if (gateway) {
    mcpServers.devspace = {
      type: "http",
      url: gateway,
      headers: { Authorization: "Bearer ${DEVSPACE_CLAUDE_TOKEN}" },
    };
  }
  atomicWrite(
    claudeStatePath,
    `${JSON.stringify({ ...state, hasCompletedOnboarding: true, mcpServers }, null, 2)}\n`,
  );
}

export function devspacePolicyDocument(
  config: DevspaceConfig,
  existing: ManagedPolicyDocument | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ManagedPolicyDocument {
  const limits = {
    ...existing?.limits,
    telemetry: false as const,
    connect: false as const,
    updates: { mode: "off" as const },
  };
  const settings: Record<string, { value: unknown; locked: boolean }> = {
    ...existing?.settings,
  };
  const lock = (path: string, value: unknown) => {
    settings[path] = { value, locked: true };
  };
  if (config.mcpGatewayUrl) {
    lock("mcpServers.devspace", {
      enabled: true,
      transport: {
        type: "http",
        url: config.mcpGatewayUrl,
        headers: [],
      },
    });
  }
  if (config.mode === "personal") {
    return {
      schemaVersion: 1,
      organization: existing?.organization ?? "DevSpace",
      ...existing,
      settings,
      limits,
    };
  }
  prepareProviderHomes(config);
  for (const driver of DEFAULT_DRIVERS) {
    lock(`providerInstances.${driver}`, { driver, enabled: false });
  }
  lock(`providerInstances.${CLAUDE_INSTANCE}`, {
    driver: "claudeAgent",
    displayName: "DevSpace Claude (default subscription)",
    enabled: true,
    config: {
      enabled: true,
      homePath: config.claudeHome,
      launchArgs: `--add-dir=${VIRTUAL_WORKSPACES}`,
      ...(env.DEVSPACE_CLAUDE_BINARY ? { binaryPath: env.DEVSPACE_CLAUDE_BINARY } : {}),
    },
    environment: [
      { name: "ANTHROPIC_BASE_URL", value: `${config.proxyUrl}/anthropic`, sensitive: false },
      { name: "CLAUDE_CONFIG_DIR", value: config.claudeHome, sensitive: false },
    ],
  });
  lock(`providerInstances.${CODEX_INSTANCE}`, {
    driver: "codex",
    displayName: "DevSpace Codex (default subscription)",
    enabled: true,
    config: {
      enabled: true,
      setupMode: "existing",
      homePath: config.codexHome,
      ...(env.DEVSPACE_CODEX_BINARY ? { binaryPath: env.DEVSPACE_CODEX_BINARY } : {}),
    },
    environment: [{ name: "CODEX_HOME", value: config.codexHome, sensitive: false }],
  });

  const preferred = env.DEVSPACE_DEFAULT_PROVIDER?.trim() || "claude";
  if (preferred !== "claude" && preferred !== "codex") {
    throw new Error("DEVSPACE_DEFAULT_PROVIDER must be claude or codex.");
  }
  const claudeModel = env.DEVSPACE_CLAUDE_MODEL?.trim() || "claude-opus-5-6";
  const codexModel = env.DEVSPACE_CODEX_MODEL?.trim() || DEFAULT_MODEL;
  const selection =
    preferred === "claude"
      ? { instanceId: CLAUDE_INSTANCE, model: claudeModel }
      : { instanceId: CODEX_INSTANCE, model: codexModel };
  const textSelection =
    preferred === "claude"
      ? { instanceId: CLAUDE_INSTANCE, model: "claude-haiku-5-5" }
      : { instanceId: CODEX_INSTANCE, model: DEFAULT_TEXT_GENERATION_MODEL };
  settings.defaultModelSelection ??= { value: selection, locked: false };
  settings.textGenerationModelSelection ??= { value: textSelection, locked: false };

  return {
    ...existing,
    schemaVersion: 1,
    organization: "DevSpace",
    settings,
    limits,
  } as ManagedPolicyDocument;
}

function sameOrPublic(value: unknown, actual: unknown): boolean {
  if (NodeUtil.isDeepStrictEqual(value, actual)) return true;
  if (!isRecord(actual) || !isRecord(value)) return false;
  return NodeUtil.isDeepStrictEqual(value, publicProviderInstance(actual as { driver: unknown }));
}

function withGatewayAuth(settings: ServerSettings, config: DevspaceConfig): ServerSettings {
  if (!config.mcpGatewayUrl || !config.token) return settings;
  const current = settings.mcpServers.devspace;
  if (!current || current.transport.type !== "http") return settings;
  return {
    ...settings,
    mcpServers: {
      ...settings.mcpServers,
      devspace: {
        ...current,
        transport: {
          ...current.transport,
          headers: [{ name: "Authorization", value: `Bearer ${config.token}`, sensitive: true }],
        },
      },
    },
  };
}

/** Reject removal and changes, and keep managed instances out of the user's settings file. */
export function enforceDevspaceLocks(
  managed: ManagedSettings,
  config: DevspaceConfig,
): ManagedSettings {
  const applyGateway = (inner: ManagedSettings): ManagedSettings => ({
    ...inner,
    applyLocks: (settings) => withGatewayAuth(inner.applyLocks(settings), config),
  });
  if (config.mode !== "pooled") return applyGateway(managed);
  const lockedIds = [...MANAGED, ...DEFAULT_DRIVERS];
  return applyGateway({
    ...managed,
    applyLocks: (settings) => {
      const locked = managed.applyLocks(settings);
      let changed = false;
      const projects: Record<string, unknown> = {};
      for (const [projectId, overrides] of Object.entries(locked.projectSettingsOverrides)) {
        projects[projectId] = overrides;
        if (!isRecord(overrides) || !isRecord(overrides.providerInstances)) continue;
        const instances = overrides.providerInstances;
        if (lockedIds.some((id) => Object.hasOwn(instances, id))) {
          changed = true;
          projects[projectId] = {
            ...overrides,
            providerInstances: Object.fromEntries(
              Object.entries(instances).filter(([id]) => !lockedIds.includes(id)),
            ),
          };
        }
      }
      return changed
        ? ({ ...locked, projectSettingsOverrides: projects } as ServerSettings)
        : locked;
    },
    vetWrite: (current, next, patch) => {
      const currentInstances = current.providerInstances as Record<string, unknown>;
      const nextInstances = next.providerInstances as Record<string, unknown>;
      for (const id of lockedIds) {
        if (
          currentInstances[id] !== undefined &&
          !sameOrPublic(nextInstances[id], currentInstances[id])
        ) {
          return { _tag: "Locked", path: `providerInstances.${id}` };
        }
      }
      for (const [projectId, overrides] of Object.entries(next.projectSettingsOverrides)) {
        if (!isRecord(overrides) || !isRecord(overrides.providerInstances)) continue;
        const previous = (current.projectSettingsOverrides as Record<string, unknown>)[projectId];
        const previousInstances =
          isRecord(previous) && isRecord(previous.providerInstances)
            ? previous.providerInstances
            : {};
        for (const id of lockedIds) {
          const value = (overrides.providerInstances as Record<string, unknown>)[id];
          if (value !== undefined && !NodeUtil.isDeepStrictEqual(value, previousInstances[id])) {
            return {
              _tag: "Locked",
              path: `projectSettingsOverrides.${projectId}.providerInstances.${id}`,
            };
          }
        }
      }

      const restore = (value: unknown): unknown => {
        if (!isRecord(value) || !isRecord(value.providerInstances)) return value;
        const instances = { ...value.providerInstances };
        for (const id of lockedIds) {
          if (
            instances[id] !== undefined &&
            currentInstances[id] !== undefined &&
            sameOrPublic(instances[id], currentInstances[id])
          ) {
            instances[id] = currentInstances[id];
          }
        }
        return { ...value, providerInstances: instances };
      };
      const result = managed.vetWrite(current, restore(next) as ServerSettings, restore(patch));
      if (result._tag !== "Allowed") return result;
      const persisted: Record<string, unknown> = { ...result.settings.providerInstances };
      for (const id of lockedIds) delete persisted[id];
      return {
        _tag: "Allowed",
        settings: { ...result.settings, providerInstances: persisted } as ServerSettings,
      };
    },
  });
}

const CLAUDE_CONFLICTING_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

export function devspaceClaudeEnvironment(
  claude: { readonly homePath: string },
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (process.env.T3CODE_DEVSPACE !== "1" && process.env.G3CODE_DEVSPACE !== "1") {
    return environment;
  }
  const config = readDevspaceConfig();
  if (config?.mode !== "pooled") return environment;
  const home = claude.homePath.trim() || environment.CLAUDE_CONFIG_DIR?.trim() || "";
  if (!home || NodePath.resolve(home) !== config.claudeHome) {
    return withoutDevspaceSecrets(environment);
  }
  const next: NodeJS.ProcessEnv = { ...environment };
  for (const name of CLAUDE_CONFLICTING_ENV) delete next[name];
  next.ANTHROPIC_BASE_URL = `${config.proxyUrl}/anthropic`;
  next.ANTHROPIC_AUTH_TOKEN = config.token;
  next.CLAUDE_CONFIG_DIR = config.claudeHome;
  next.DEVSPACE_CLAUDE_TOKEN = config.token;
  next.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  delete next.DEVSPACE_TOKEN;
  delete next.DEVSPACE_MCP_TOKEN;
  return next;
}

export function devspaceCodexEnvironment(
  codex: { readonly homePath: string },
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (process.env.T3CODE_DEVSPACE !== "1" && process.env.G3CODE_DEVSPACE !== "1") {
    return environment;
  }
  const config = readDevspaceConfig();
  if (config?.mode !== "pooled") return environment;
  const home = codex.homePath.trim() || environment.CODEX_HOME?.trim() || "";
  if (!home || NodePath.resolve(home) !== config.codexHome) {
    return withoutDevspaceSecrets(environment);
  }
  const next: NodeJS.ProcessEnv = { ...environment };
  delete next.OPENAI_API_KEY;
  delete next.CODEX_API_KEY;
  delete next.OPENAI_BASE_URL;
  delete next.T3CODE_CODEX_LAUNCH_ARGS;
  delete next.DEVSPACE_TOKEN;
  delete next.DEVSPACE_MCP_TOKEN;
  next.CODEX_HOME = config.codexHome;
  next.DEVSPACE_CODEX_TOKEN = config.token;
  return next;
}

function withoutDevspaceSecrets(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...environment };
  delete next.DEVSPACE_TOKEN;
  delete next.DEVSPACE_MCP_TOKEN;
  return next;
}
