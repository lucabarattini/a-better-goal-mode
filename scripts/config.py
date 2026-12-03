import hmac
import importlib
import importlib.util
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SKILL_DIR = Path(os.environ.get("ABGM_SKILL_DIR", REPO_ROOT / ".claude" / "skills" / "a-better-goal-mode"))

sys.dont_write_bytecode = True
SKILL_SPEC = importlib.util.spec_from_file_location("abgm_skill", SKILL_DIR / "main.py")
skill = importlib.util.module_from_spec(SKILL_SPEC)
sys.modules["abgm_skill"] = skill
SKILL_SPEC.loader.exec_module(skill)


# ----- Load KEY=value lines from a .env file without overriding the real environment -----
def load_dotenv(path=REPO_ROOT / ".env"):
    path = Path(path)
    if not path.exists():
        return []

    loaded = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if "=" not in line or line.lstrip().startswith("#"):
            continue
        key, value = line.split("=", 1)
        key, value = key.strip().upper(), value.strip().strip('"').strip("'")
        if key and value and key not in os.environ:
            os.environ[key] = value
            loaded.append(key)

    return loaded


# ----- Tokens accepted by the server, from ACCESS_TOKEN (comma separated) -----
def read_access_tokens():
    return [token.strip() for token in os.environ.get("ACCESS_TOKEN", "").split(",") if token.strip()]


# ----- Constant-time check of a raw token against every accepted token -----
def check_token(token):
    if not token:
        return False

    matches = [hmac.compare_digest(token.encode(), allowed.encode()) for allowed in read_access_tokens()]
    return any(matches)


# ----- Check an "Authorization: Bearer <token>" header value -----
def check_bearer_header(header_value):
    scheme, _, token = (header_value or "").partition(" ")
    return scheme.lower() == "bearer" and check_token(token.strip())


# ----- Credentials the server passes to the skill for Datalab and the Bedrock critic -----
def build_server_credentials():
    keys = skill.SECRET_KEYS + skill.CONFIG_KEYS
    values = {key: os.environ[key] for key in keys if os.environ.get(key)}
    values["ABGM_CRITIC"] = "bedrock"

    return values


# ----- Environment for the Claude Code process: Claude Platform on AWS if its key is set, else Bedrock -----
def build_agent_env():
    common = {"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1", "DISABLE_AUTOUPDATER": "1"}

    if os.environ.get("ANTHROPIC_AWS_API_KEY"):
        return {
            **common,
            "CLAUDE_CODE_USE_ANTHROPIC_AWS": "1",
            "CLAUDE_CODE_USE_BEDROCK": "0",
            "ANTHROPIC_AWS_API_KEY": os.environ["ANTHROPIC_AWS_API_KEY"],
            "ANTHROPIC_AWS_WORKSPACE_ID": os.environ.get("ANTHROPIC_AWS_WORKSPACE_ID", ""),
            "AWS_REGION": os.environ.get("ABGM_CLAUDE_REGION", "us-east-1"),
            "ANTHROPIC_DEFAULT_OPUS_MODEL": os.environ.get("ABGM_OPUS_MODEL", "claude-opus-5"),
            "ANTHROPIC_DEFAULT_SONNET_MODEL": os.environ.get("ABGM_SONNET_MODEL", "claude-sonnet-5-5"),
            "ANTHROPIC_DEFAULT_HAIKU_MODEL": os.environ.get("ABGM_HAIKU_MODEL", "claude-haiku-4-5-20251001"),
        }

    return {
        **common,
        "CLAUDE_CODE_USE_BEDROCK": "1",
        "AWS_BEARER_TOKEN_BEDROCK": os.environ.get("AWS_BEARER_TOKEN_BEDROCK", ""),
        "AWS_REGION": os.environ.get("ABGM_CLAUDE_REGION", os.environ.get("AWS_REGION", "us-east-2")),
        "ANTHROPIC_DEFAULT_OPUS_MODEL": os.environ.get("ABGM_OPUS_MODEL", "us.anthropic.claude-opus-5"),
        "ANTHROPIC_DEFAULT_SONNET_MODEL": os.environ.get("ABGM_SONNET_MODEL", "us.anthropic.claude-sonnet-5-5"),
        "ANTHROPIC_DEFAULT_HAIKU_MODEL": os.environ.get(
            "ABGM_HAIKU_MODEL", "us.anthropic.claude-haiku-4-5-20251001-v1:0"
        ),
    }
