import hmac
import importlib
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SKILL_DIR = Path(os.environ.get("ABGM_SKILL_DIR", REPO_ROOT / ".claude" / "skills" / "a-better-goal-mode"))

sys.dont_write_bytecode = True
if str(SKILL_DIR) not in sys.path:
    sys.path.insert(0, str(SKILL_DIR))
skill = importlib.import_module("main")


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
