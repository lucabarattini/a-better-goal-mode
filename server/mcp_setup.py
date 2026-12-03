import os
from pathlib import Path

from fastmcp import FastMCP
from fastmcp.server.auth import AccessToken, TokenVerifier
from fastmcp.skills.provider import SkillsDirectoryProvider

from scripts.config import REPO_ROOT, check_token
from server.critic import run_server_critic

SKILLS_ROOT = Path(os.environ.get("ABGM_SKILLS_ROOT", "/app/skills"))
LOCAL_SKILLS_ROOT = REPO_ROOT / ".claude" / "skills"


class SharedTokenVerifier(TokenVerifier):
    # ----- Accept a bearer token only if it matches ACCESS_TOKEN (constant time) -----
    async def verify_token(self, token: str) -> AccessToken | None:
        if not check_token(token):
            return None

        return AccessToken(token=token, client_id="abgm-user", scopes=[])


# ----- Skills folder: /app/skills in the container, .claude/skills when developing -----
def find_skills_root():
    return SKILLS_ROOT if SKILLS_ROOT.exists() else LOCAL_SKILLS_ROOT


# ----- MCP server: the skill over Skills-over-MCP plus the critic tool -----
def build_mcp():
    mcp = FastMCP(
        "a-better-goal-mode",
        instructions=(
            "Serves the a-better-goal-mode skill. Read skill://a-better-goal-mode/SKILL.md and follow it. "
            "The critic tool reviews a tagged answer with Kimi on Bedrock."
        ),
        providers=[SkillsDirectoryProvider(find_skills_root())],
        auth=SharedTokenVerifier(),
    )

    # ----- Tool: adversarial review of a tagged answer, judged from the quotes it contains -----
    @mcp.tool
    async def critic(answer_markdown: str) -> list[dict]:
        """Adversarial review of an answer tagged with [PAPER ...], [REASONING] and [HYPOTHESIS].
        Returns at most 12 findings with severity BLOCK, REVISE or NOTE. Treat findings as claims to check."""
        return await run_server_critic(answer_markdown)

    return mcp


mcp = build_mcp()
mcp_app = mcp.http_app(path="/")
