/**
 * Id, aliases and home override from the Agents table in packages/agent-kit/README.md.
 * Capability flags are not stored here; the support table reads them from the provider objects.
 */
export interface AgentIdentity {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly home: { readonly en: string; readonly zh: string };
}

export const AGENT_IDENTITY: readonly AgentIdentity[] = [
  {
    id: "auggie",
    name: "Auggie CLI",
    aliases: [],
    home: {
      en: "AUGGIE_CODING_AGENT_DIR, then AUGMENT_CACHE_DIR, then ~/.augment; platform credentials follow AUGMENT_CACHE_DIR only",
      zh: "AUGGIE_CODING_AGENT_DIR → AUGMENT_CACHE_DIR → ~/.augment；平台凭据仅跟随 AUGMENT_CACHE_DIR"
    }
  },
  {
    id: "goose",
    name: "Goose",
    aliases: [],
    home: {
      en: "GOOSE_PATH_ROOT/data; XDG data/goose on macOS/Linux; APPDATA/Block/goose/data on Windows",
      zh: "GOOSE_PATH_ROOT/data；macOS/Linux 使用 XDG data/goose；Windows 使用 APPDATA/Block/goose/data"
    }
  },
  {
    id: "cline",
    name: "Cline CLI",
    aliases: [],
    home: {
      en: "CLINE_DIR, ~/.cline (configuration); CLINE_DATA_DIR overrides data only",
      zh: "CLINE_DIR，~/.cline（配置）；CLINE_DATA_DIR 仅替换数据目录"
    }
  },
  {
    id: "amp",
    name: "Amp",
    aliases: [],
    home: {
      en: "$XDG_CONFIG_HOME/amp, ~/.config/amp (configuration)",
      zh: "$XDG_CONFIG_HOME/amp，~/.config/amp（配置）"
    }
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    aliases: ["qwen"],
    home: {
      en: "QWEN_HOME (expands ~), ~/.qwen; custom runtime roots need explicit homes",
      zh: "QWEN_HOME（展开 ~），~/.qwen；自定义运行目录需显式传入 homes"
    }
  },
  {
    id: "droid",
    name: "Factory Droid",
    aliases: [],
    home: {
      en: "FACTORY_HOME_OVERRIDE replaces the user's home, ~/.factory",
      zh: "FACTORY_HOME_OVERRIDE 替换用户主目录，~/.factory"
    }
  },
  {
    id: "claude-code",
    name: "Claude Code",
    aliases: ["claude"],
    home: { en: "CLAUDE_CONFIG_DIR, ~/.claude", zh: "CLAUDE_CONFIG_DIR，~/.claude" }
  },
  {
    id: "codex",
    name: "Codex",
    aliases: [],
    home: {
      en: "CODEX_HOME, ~/.codex (archived sessions included)",
      zh: "CODEX_HOME，~/.codex（包含已归档会话）"
    }
  },
  {
    id: "cursor",
    name: "Cursor",
    aliases: ["cursor-agent"],
    home: {
      en: "none: CURSOR_CONFIG_DIR, $XDG_CONFIG_HOME/cursor, ~/.cursor",
      zh: "无：CURSOR_CONFIG_DIR，$XDG_CONFIG_HOME/cursor，~/.cursor"
    }
  },
  {
    id: "dsh",
    name: "DeepSeek Harness",
    aliases: [],
    home: { en: "DSH_HOME (expands ~), ~/.dsh", zh: "DSH_HOME（展开 ~），~/.dsh" }
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    aliases: ["gemini"],
    home: {
      en: "GEMINI_CLI_HOME replaces the user's home, ~/.gemini",
      zh: "GEMINI_CLI_HOME 替换用户主目录，~/.gemini"
    }
  },
  {
    id: "grok",
    name: "Grok Build",
    aliases: [],
    home: { en: "GROK_HOME, ~/.grok", zh: "GROK_HOME，~/.grok" }
  },
  {
    id: "opencode",
    name: "opencode",
    aliases: [],
    home: {
      en: "$XDG_DATA_HOME/opencode, ~/.local/share/opencode",
      zh: "$XDG_DATA_HOME/opencode，~/.local/share/opencode"
    }
  },
  {
    id: "pi",
    name: "Pi",
    aliases: [],
    home: {
      en: "PI_CODING_AGENT_DIR (expands ~), ~/.pi/agent",
      zh: "PI_CODING_AGENT_DIR（展开 ~），~/.pi/agent"
    }
  },
  {
    id: "dim",
    name: "DimCode",
    aliases: [],
    home: {
      en: "DIMCODE_HOME (appends v2), ~/.dimcode/v2",
      zh: "DIMCODE_HOME（拼接 v2），~/.dimcode/v2"
    }
  },
  {
    id: "kilo",
    name: "Kilo CLI",
    aliases: ["kilocode"],
    home: {
      en: "$XDG_DATA_HOME/kilo, ~/.local/share/kilo (data); plugins use $XDG_CONFIG_HOME/kilo",
      zh: "$XDG_DATA_HOME/kilo，~/.local/share/kilo（数据）；插件使用 $XDG_CONFIG_HOME/kilo"
    }
  },
  {
    id: "kimi",
    name: "Kimi Code",
    aliases: [],
    home: { en: "KIMI_CODE_HOME, ~/.kimi-code", zh: "KIMI_CODE_HOME，~/.kimi-code" }
  },
  {
    id: "qoder",
    name: "Qoder CLI",
    aliases: [],
    home: { en: "QODER_CONFIG_DIR, ~/.qoder", zh: "QODER_CONFIG_DIR，~/.qoder" }
  },
  {
    id: "zcode",
    name: "ZCode",
    aliases: [],
    home: { en: "ZCODE_STORAGE_DIR, ~/.zcode", zh: "ZCODE_STORAGE_DIR，~/.zcode" }
  },
  {
    id: "agy",
    name: "Antigravity CLI",
    aliases: [],
    home: {
      en: "ANTIGRAVITY_GEMINI_DIR (names the Gemini dir), ~/.gemini",
      zh: "ANTIGRAVITY_GEMINI_DIR（指向 .gemini 目录本身），~/.gemini"
    }
  },
  {
    id: "copilot",
    name: "GitHub Copilot CLI",
    aliases: [],
    home: { en: "COPILOT_HOME, ~/.copilot", zh: "COPILOT_HOME，~/.copilot" }
  }
];
