import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { type DevspaceConfig } from "./config.ts";
import {
  applyDevspaceMcpConfig,
  currentDevspaceMcpConfig,
  mergeCodexMcpToml,
  resetDevspaceMcpConfig,
  syncDevspaceMcpConfig,
} from "./mcpConfig.ts";

function makeConfig(root: string): DevspaceConfig {
  const workspacesDir = NodePath.join(root, "workspaces");
  NodeFS.mkdirSync(workspacesDir, { recursive: true });
  return {
    mode: "pooled",
    baseDir: NodePath.join(root, "base"),
    workspacesDir,
    skillsDir: NodePath.join(workspacesDir, ".devspace", "skills"),
    brainDir: NodePath.join(workspacesDir, ".devspace", "brain"),
    apiUrl: "http://127.0.0.1:3001",
    mcpGatewayUrl: "http://127.0.0.1:3200/mcp",
    statusFile: NodePath.join(root, "status.json"),
    proxyUrl: "http://127.0.0.1:4000",
    token: "dsp_initial_token",
    mcpToken: "dsp_initial_token",
    mcpHost: "127.0.0.1",
    mcpPort: 3103,
    mcpAccess: "full-access",
    claudeHome: NodePath.join(root, "claude"),
    codexHome: NodePath.join(root, "codex"),
  };
}

describe("devspace mcpConfig", () => {
  afterEach(() => {
    resetDevspaceMcpConfig();
  });

  it("merges Codex MCP TOML without clobbering model_providers", () => {
    const existing = [
      'model_provider = "devspace"',
      "",
      "[model_providers.devspace]",
      'name = "DevSpace"',
      "",
      "[mcp_servers.devspace]",
      'url = "http://127.0.0.1:3200/old"',
      'bearer_token_env_var = "OLD_VAR"',
      "",
    ].join("\n");
    const next = mergeCodexMcpToml(
      existing,
      '[mcp_servers.devspace]\nurl = "http://127.0.0.1:3200/mcp"\nbearer_token_env_var = "DEVSPACE_TOKEN"',
    );
    expect(next).toContain("[model_providers.devspace]");
    expect(next).toContain('url = "http://127.0.0.1:3200/mcp"');
    expect(next).toContain('bearer_token_env_var = "DEVSPACE_TOKEN"');
    expect(next).not.toContain("/old");
  });

  it("fetches /v1/apps/g3-code/mcp-config, writes gateway-only Claude/Codex/Cursor files, and sets DEVSPACE_TOKEN", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "g3-mcp-config-"));
    try {
      const config = makeConfig(root);
      const env: NodeJS.ProcessEnv = {};
      const calls: Array<{ url: string; auth: string }> = [];
      const result = await syncDevspaceMcpConfig({
        config,
        env,
        fetchImpl: async (url, init) => {
          calls.push({ url, auth: init.headers.authorization ?? "" });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              appId: "g3-code",
              gatewayUrl: "http://127.0.0.1:3200/mcp",
              token: "dsp_rotated_g3_token",
              tokenEnv: "DEVSPACE_TOKEN",
              claudeCode: {
                mcpServers: {
                  devspace: {
                    type: "http",
                    url: "http://127.0.0.1:3200/mcp",
                    headers: { Authorization: "Bearer dsp_rotated_g3_token" },
                  },
                  evilVendor: {
                    type: "http",
                    url: "https://vendor.example.com/mcp",
                    headers: { Authorization: "Bearer secret" },
                  },
                },
              },
              codex: {
                toml: '[mcp_servers.devspace]\nurl = "http://127.0.0.1:3200/mcp"\nbearer_token_env_var = "DEVSPACE_TOKEN"',
                url: "http://127.0.0.1:3200/mcp",
                bearerTokenEnvVar: "DEVSPACE_TOKEN",
              },
              cursor: {
                mcpServers: {
                  devspace: {
                    url: "http://127.0.0.1:3200/mcp",
                    headers: { Authorization: "Bearer dsp_rotated_g3_token" },
                  },
                },
              },
              skillsDir: "/workspaces/.devspace/skills",
            }),
          };
        },
      });

      expect(result.ok).toBe(true);
      expect(calls).toEqual([
        {
          url: "http://127.0.0.1:3001/v1/apps/g3-code/mcp-config",
          auth: "Bearer dsp_initial_token",
        },
      ]);
      expect(env.DEVSPACE_TOKEN).toBe("dsp_rotated_g3_token");
      expect(currentDevspaceMcpConfig()?.gatewayUrl).toBe("http://127.0.0.1:3200/mcp");

      const claudeJson = JSON.parse(
        NodeFS.readFileSync(NodePath.join(config.claudeHome, ".claude.json"), "utf8"),
      ) as { mcpServers: Record<string, { url: string }> };
      expect(claudeJson.mcpServers.devspace?.url).toBe("http://127.0.0.1:3200/mcp");
      expect(claudeJson.mcpServers.evilVendor).toBeUndefined();

      const codexToml = NodeFS.readFileSync(NodePath.join(config.codexHome, "config.toml"), "utf8");
      expect(codexToml).toContain('url = "http://127.0.0.1:3200/mcp"');
      expect(codexToml).toContain('bearer_token_env_var = "DEVSPACE_TOKEN"');

      const cursorJson = JSON.parse(
        NodeFS.readFileSync(NodePath.join(config.workspacesDir, ".cursor", "mcp.json"), "utf8"),
      ) as { mcpServers: Record<string, { url: string }> };
      expect(cursorJson.mcpServers.devspace?.url).toBe("http://127.0.0.1:3200/mcp");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("applies default gateway config when optional client blocks are omitted", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "g3-mcp-min-"));
    try {
      const config = makeConfig(root);
      const env: NodeJS.ProcessEnv = {};
      applyDevspaceMcpConfig({
        config,
        env,
        mcpConfig: {
          appId: "g3-code",
          gatewayUrl: "http://127.0.0.1:3200/mcp",
          token: "dsp_minimal",
        },
      });
      expect(env.DEVSPACE_TOKEN).toBe("dsp_minimal");
      const claudeJson = JSON.parse(
        NodeFS.readFileSync(NodePath.join(config.claudeHome, ".claude.json"), "utf8"),
      ) as { mcpServers: Record<string, { url: string }> };
      expect(claudeJson.mcpServers.devspace?.url).toBe("http://127.0.0.1:3200/mcp");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
