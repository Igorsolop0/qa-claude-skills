{
  "version": "0.3.0",
  "config_path": null,
  "config_source": "built-in-defaults",
  "project_path": "./qa-coordinator.project.json",
  "policy": {
    "allowed_families": [
      "openai"
    ],
    "sensitive_terms": [
      "priority ticket"
    ],
    "test_dir": null
  },
  "profiles": {
    "gpt": {
      "ready": true,
      "active_backend": "codex-cli",
      "active_transport": "cli",
      "family": "openai",
      "description": "Primary independent reviewer (ChatGPT subscription via Codex CLI, fallback to OpenAI API)",
      "reason": null,
      "backends": [
        {
          "id": "codex-cli",
          "transport": "cli",
          "family": "openai",
          "gateway": false,
          "preset": "codex",
          "command": "codex",
          "binary": "/usr/local/bin/codex",
          "ready": true,
          "auth_checked": true,
          "setup": "codex login",
          "model": null
        },
        {
          "id": "openai-api",
          "transport": "openai-compatible",
          "family": "openai",
          "gateway": false,
          "base_url": "https://api.openai.com/v1",
          "api_key_env": "OPENAI_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "OPENAI_API_KEY is not set",
          "setup": "call connect_model with provider \"gpt\" and paste the key in the page it opens (or export OPENAI_API_KEY=... before Claude Code starts)",
          "model": "gpt-6.2-sol"
        }
      ]
    },
    "gemini": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": "google",
      "description": "Independent bias reader & visual checker (Antigravity CLI subscription -> Gemini CLI -> Gemini API)",
      "reason": "family \"google\" is not allowed by qa-coordinator.project.json",
      "backends": [
        {
          "id": "antigravity-cli",
          "transport": "cli",
          "family": "google",
          "gateway": true,
          "operator": "google",
          "preset": "antigravity",
          "command": "agy",
          "ready": false,
          "reason": "family \"google\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"google\" to allowed_families in qa-coordinator.project.json",
          "model": null,
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "google"
          ]
        },
        {
          "id": "gemini-cli",
          "transport": "cli",
          "family": "google",
          "gateway": false,
          "preset": "gemini-cli",
          "command": "gemini",
          "ready": false,
          "reason": "family \"google\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"google\" to allowed_families in qa-coordinator.project.json",
          "model": null,
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "google"
          ]
        },
        {
          "id": "gemini-api",
          "transport": "gemini-api",
          "family": "google",
          "gateway": false,
          "base_url": "https://generativelanguage.googleapis.com/v1beta",
          "api_key_env": "GEMINI_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "family \"google\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"google\" to allowed_families in qa-coordinator.project.json",
          "model": "gemini-3.5-pro",
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "google"
          ]
        }
      ]
    },
    "claude": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": "anthropic",
      "description": "Claude Pro/Max subscription via official Claude Code CLI, fallback to the Anthropic API",
      "reason": "family \"anthropic\" is not allowed by qa-coordinator.project.json",
      "backends": [
        {
          "id": "claude-cli",
          "transport": "cli",
          "family": "anthropic",
          "gateway": false,
          "preset": "claude",
          "command": "claude",
          "binary": "/usr/local/bin/claude",
          "ready": false,
          "auth_checked": true,
          "setup": "add \"anthropic\" to allowed_families in qa-coordinator.project.json",
          "model": null,
          "family_allowed": false,
          "ready_if_allowed": true,
          "missing_families": [
            "anthropic"
          ],
          "reason": "family \"anthropic\" is not allowed by qa-coordinator.project.json"
        },
        {
          "id": "anthropic-api",
          "transport": "anthropic-api",
          "family": "anthropic",
          "gateway": false,
          "base_url": "https://api.anthropic.com",
          "api_key_env": "QA_ANTHROPIC_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "family \"anthropic\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"anthropic\" to allowed_families in qa-coordinator.project.json",
          "model": "claude-opus-5-5",
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "anthropic"
          ]
        }
      ]
    },
    "deepseek": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": "deepseek",
      "description": "DeepSeek OpenAI-compatible API (DeepSeek-V4.1-Flash / V4-Pro)",
      "reason": "family \"deepseek\" is not allowed by qa-coordinator.project.json",
      "backends": [
        {
          "id": "deepseek-api",
          "transport": "openai-compatible",
          "family": "deepseek",
          "gateway": false,
          "base_url": "https://api.deepseek.com",
          "api_key_env": "DEEPSEEK_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "family \"deepseek\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"deepseek\" to allowed_families in qa-coordinator.project.json",
          "model": "deepseek-flash",
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "deepseek"
          ]
        }
      ]
    },
    "glm": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": "zhipu",
      "description": "Z.AI / Zhipu GLM OpenAI-compatible API",
      "reason": "family \"zhipu\" is not allowed by qa-coordinator.project.json",
      "backends": [
        {
          "id": "glm-api",
          "transport": "openai-compatible",
          "family": "zhipu",
          "gateway": false,
          "base_url": "https://api.z.ai/api/paas/v4",
          "api_key_env": "ZAI_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "family \"zhipu\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"zhipu\" to allowed_families in qa-coordinator.project.json",
          "model": "glm-5.4",
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "zhipu"
          ]
        }
      ]
    },
    "openrouter": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": null,
      "description": "OpenRouter OpenAI-compatible gateway",
      "reason": "profile \"openrouter\" has no model family, so qa-coordinator.project.json cannot allow it",
      "backends": [
        {
          "id": "openrouter-api",
          "transport": "openai-compatible",
          "family": null,
          "gateway": true,
          "operator": "openrouter",
          "base_url": "https://openrouter.ai/api/v1",
          "api_key_env": "OPENROUTER_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "profile \"openrouter\" has no model family, so qa-coordinator.project.json cannot allow it",
          "setup": "give \"openrouter-api\" a model id whose vendor is recognised, or set \"gateway\": false and \"family\" on it in models.json",
          "model": null,
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "openrouter"
          ]
        }
      ]
    },
    "xai": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": "xai",
      "description": "xAI Grok OpenAI-compatible API",
      "reason": "family \"xai\" is not allowed by qa-coordinator.project.json",
      "backends": [
        {
          "id": "xai-api",
          "transport": "openai-compatible",
          "family": "xai",
          "gateway": false,
          "base_url": "https://api.x.ai/v1",
          "api_key_env": "XAI_API_KEY",
          "key_present": false,
          "key_source": null,
          "ready": false,
          "reason": "family \"xai\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"xai\" to allowed_families in qa-coordinator.project.json",
          "model": "grok-4.7",
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "xai"
          ]
        }
      ]
    },
    "opencode": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": null,
      "description": "OpenCode CLI (multi-provider local auth)",
      "reason": "profile \"opencode\" has no model family, so qa-coordinator.project.json cannot allow it",
      "backends": [
        {
          "id": "opencode-cli",
          "transport": "cli",
          "family": null,
          "gateway": true,
          "preset": "opencode",
          "command": "opencode",
          "ready": false,
          "reason": "profile \"opencode\" has no model family, so qa-coordinator.project.json cannot allow it",
          "setup": "give \"opencode-cli\" a model id whose vendor is recognised, or set \"gateway\": false and \"family\" on it in models.json",
          "model": null,
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": []
        }
      ]
    },
    "ollama": {
      "ready": false,
      "active_backend": null,
      "active_transport": null,
      "family": "local",
      "description": "Local Ollama server (OpenAI-compatible, no API key required)",
      "reason": "family \"local\" is not allowed by qa-coordinator.project.json",
      "backends": [
        {
          "id": "ollama-local",
          "transport": "openai-compatible",
          "family": "local",
          "gateway": false,
          "base_url": "http://127.0.0.1:11434/v1",
          "api_key_env": null,
          "key_present": false,
          "key_source": null,
          "requires_key": false,
          "ready": false,
          "reason": "family \"local\" is not allowed by qa-coordinator.project.json",
          "setup": "add \"local\" to allowed_families in qa-coordinator.project.json",
          "model": "qwen2.5-coder:14b",
          "family_allowed": false,
          "ready_if_allowed": false,
          "missing_families": [
            "local"
          ]
        }
      ]
    }
  },
  "run_dir": ".qa-coordinator-runs",
  "ready_profiles": [
    "gpt"
  ],
  "calls_used": 0,
  "max_calls_per_run": 20,
  "process_calls_used": 0,
  "max_calls_per_process": 100,
  "run_id": "default"
}
