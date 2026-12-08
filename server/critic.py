import asyncio
import json

from starlette.requests import Request
from starlette.responses import JSONResponse

from server.config import build_server_credentials, check_bearer_header, skill

MAX_BODY_BYTES = 256 * 1024


# ----- Run Kimi on Bedrock over an answer and the pages the client chose to send -----
async def run_server_critic(answer, pages_text="", data="", question="", library=""):
    credentials = build_server_credentials()
    base, api_key, model = skill.get_critic_endpoint("bedrock", credentials)
    if not api_key:
        raise skill.AbortError("The server has no AWS_BEARER_TOKEN_BEDROCK")

    messages = skill.build_critic_messages(answer, pages_text, data, question, library)
    secrets = skill.list_loaded_secrets(credentials)
    text = await asyncio.to_thread(skill.request_critic_reply, "bedrock", base, api_key, model, messages, secrets)

    return skill.parse_critique(text)


# ----- POST /critic: answer, optional pages and data in, findings out (Bearer required) -----
async def serve_critic(request: Request):
    if not check_bearer_header(request.headers.get("authorization")):
        return JSONResponse({"error": "unauthorized"}, status_code=401)

    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        return JSONResponse({"error": "payload larger than 256 KB"}, status_code=413)
    try:
        payload = json.loads(body)
        answer = str(payload["answer"])
    except (json.JSONDecodeError, KeyError, TypeError):
        return JSONResponse({"error": "send JSON with an 'answer' field"}, status_code=400)

    try:
        items = await run_server_critic(
            answer,
            str(payload.get("pages_text", "")),
            str(payload.get("data", "")),
            str(payload.get("question", "")),
            str(payload.get("library", "")),
        )
    except skill.AbortError as error:
        return JSONResponse({"error": skill.redact(error)}, status_code=502)

    return JSONResponse({"items": items})
