import asyncio
import datetime
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
import time
import uuid
from pathlib import Path, PurePosixPath

import uvicorn
from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ResultMessage,
    StreamEvent,
    ThinkingBlock,
    ToolResultBlock,
    ToolUseBlock,
    UserMessage,
    create_sdk_mcp_server,
    tool,
)
from claude_agent_sdk.types import HookMatcher, PermissionResultAllow, PermissionResultDeny
from starlette.applications import Starlette
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.websockets import WebSocket, WebSocketDisconnect

from server import cache
from server.config import REPO_ROOT, SKILL_DIR, build_agent_env, check_token, load_dotenv, skill
from server.convert_to_md import convert_pdf_bytes, serve_convert
from server.critic import run_server_critic, serve_critic
from server.mcp_setup import mcp_app

load_dotenv()

WEB_DIR = REPO_ROOT / "web"
DEMO_PAPERS = REPO_ROOT / "demo" / "RNA-SEQ" / "papers.json"
SESSION_BUDGET_USD = float(os.environ.get("ABGM_SESSION_BUDGET_USD", "5"))
DAILY_BUDGET_USD = float(os.environ.get("ABGM_DAILY_BUDGET_USD", "50"))
DEMO_MODEL = os.environ.get("ABGM_DEMO_MODEL", "opus")
NOTES_MODEL_ID = os.environ.get("ABGM_NOTES_MODEL", "claude-opus-5")
SESSION_SECONDS = 25 * 60
QUESTION_SECONDS = 10 * 60

MAX_PROJECT_BYTES = 50 * 1024 * 1024
MAX_PROJECT_FILES = 3000
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_PDFS = 25
MAX_PDF_BYTES = 20 * 1024 * 1024
SECONDS_PER_PAGE = 2.5

EXCLUDED_PATH = re.compile(
    r"(^|/)(\.git|node_modules|\.venv|venv|__pycache__|\.research|\.claude|\.agents)(/|$)"
    r"|(^|/)\.env[^/]*$|\.(pem|key|p12|pfx)$|(^|/)id_[^/]*$|(^|/)credentials[^/]*$",
    re.IGNORECASE,
)
GITHUB_URL = re.compile(r"^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?(\.git)?/?$")
ALWAYS_ALLOWED = {
    "Skill",
    "Agent",
    "Task",
    "TodoWrite",
    "mcp__abgm__check_citation",
    "mcp__abgm__critic",
}
READ_TOOLS = {"Read", "Grep", "Glob"}
INGESTED_DIR_NAME = "ingested-papers"
TUTORIAL_CASES = {
    "de-genes": "Nissle-Scout, the RNA-seq pipeline up to read counting",
    "promoters": "Nissle-Scout, the RNA-seq pipeline up to ranked candidate genes",
}
WRITE_TOOLS = {"Write", "Edit"}

ACTIVE_IPS = set()


class DemoSession:
    # ----- One temporary session folder, one agent, one browser (or a headless caller) -----
    def __init__(self, send, privileged=False, model=DEMO_MODEL):
        self.send = send
        self.model = model
        self.privileged = privileged
        self.root = Path(tempfile.mkdtemp(prefix="abgm-session-")).resolve()
        self.notes_path = self.root / ".research" / "notes.md"
        self.pending_answers = {}
        self.pending_file = None
        self.pdfs = {}
        self.conversions = []
        self.codebase = "none"
        self.last_check = None
        self.last_critique = None
        self.answer_text = []
        self.streamed_thinking = False
        self.reported_empty_thinking = False
        self.cost = 0.0

        for folder in ("project", "papers", ".research/ingested-papers", ".claude/skills/a-better-goal-mode"):
            (self.root / folder).mkdir(parents=True, exist_ok=True)
        for name in ("SKILL.md", "main.py"):
            shutil.copyfile(SKILL_DIR / name, self.root / ".claude" / "skills" / "a-better-goal-mode" / name)
        self.notes_path.write_text("", encoding="utf-8")

    # ----- Delete the session folder -----
    def cleanup(self):
        shutil.rmtree(self.root, ignore_errors=True)

    # ----- True when a path (absolute or relative to the session) stays inside the session -----
    def is_inside_session(self, path):
        candidate = Path(path)
        if not candidate.is_absolute():
            candidate = self.root / candidate

        try:
            candidate.resolve().relative_to(self.root)
        except (ValueError, OSError):
            return False
        return True

    # ----- Session-relative path for display -----
    def to_session_path(self, path):
        try:
            return str(Path(path).resolve().relative_to(self.root))
        except (ValueError, OSError):
            return str(path)

    # ----- Send the file tree (names only) to the browser -----
    async def send_tree(self):
        entries = []
        for path in sorted(self.root.rglob("*")):
            relative = path.relative_to(self.root).as_posix()
            if path.is_file() and not relative.startswith(".claude/"):
                entries.append(relative)

        await self.send({"type": "tree", "entries": entries[:1500], "total": len(entries)})

    # ----- Codebase: public GitHub clone, browser upload, or nothing -----
    async def set_codebase(self, message):
        mode = message.get("mode")
        project = self.root / "project"

        if mode == "github":
            url = str(message.get("url", "")).strip()
            if not GITHUB_URL.match(url):
                raise skill.AbortError("Only public https://github.com/<owner>/<repo> URLs are supported.")
            await self.send({"type": "status", "text": f"Cloning {url} (shallow, nothing is executed)"})
            await asyncio.to_thread(clone_github, url, project)
            self.codebase = url
        elif mode == "tutorial":
            self.codebase = await self.load_tutorial_repo(str(message.get("case", "")))
        elif mode == "upload":
            self.codebase = "a folder opened from the browser"
        else:
            self.codebase = "none"

        await self.send_tree()

    # ----- Store one uploaded project file after re-checking path, size and type -----
    def store_project_file(self, relative, data):
        clean = PurePosixPath(relative)
        if clean.is_absolute() or ".." in clean.parts or EXCLUDED_PATH.search(clean.as_posix()):
            return False
        if len(data) > MAX_FILE_BYTES or b"\x00" in data[:8192]:
            return False

        project = self.root / "project"
        existing = [p for p in project.rglob("*") if p.is_file()]
        if (
            len(existing) >= MAX_PROJECT_FILES
            or sum(p.stat().st_size for p in existing) + len(data) > MAX_PROJECT_BYTES
        ):
            raise skill.AbortError("Project limit reached (50 MB or 3000 files).")

        target = project / clean
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return True

    # ----- Demo papers: converted files and reading notes come from the shared cache -----
    async def load_demo_papers(self, rerun=False):
        if rerun and not self.privileged:
            raise skill.AbortError("Re-running the demo corpus needs the evaluator token.")

        papers = json.loads(DEMO_PAPERS.read_text(encoding="utf-8"))["papers"]
        missing = []
        for paper in papers:
            if paper.get("duplicate_of"):
                continue
            if rerun:
                pdf = await asyncio.to_thread(cache.read_object, cache.build_key("pdf", paper["sha256"], demo=True))
                if pdf is None:
                    missing.append(paper["title"])
                    continue
                self.conversions.append(asyncio.create_task(self.convert_and_place(pdf, paper["filename"], True)))
                continue
            placed = await asyncio.to_thread(self.place_cached_paper, paper["sha256"])
            if not placed:
                missing.append(paper["title"])

        index = "\n".join(
            f"- {paper['filename']}: {paper['title']}" for paper in papers if not paper.get("duplicate_of")
        )
        (self.root / "papers" / "index.md").write_text(index + "\n", encoding="utf-8")
        await self.send({"type": "paper_list", "papers": self.list_session_papers()})
        if missing:
            await self.send({"type": "status", "text": f"{len(missing)} demo papers are not in the cache yet."})
        await self.send_tree()

    # ----- Unpack one tutorial repository from the private cache into project/ -----
    async def load_tutorial_repo(self, case):
        if case not in TUTORIAL_CASES:
            raise skill.AbortError("Unknown tutorial case.")

        await self.send({"type": "status", "text": f"Loading the {case} repository"})
        data = await asyncio.to_thread(cache.read_object, f"demo/repos/{case}.tar.gz")
        if data is None:
            raise skill.AbortError(f"The {case} repository is not in the cache yet.")

        def unpack():
            remove_path(self.root / "project")
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
                members = [m for m in archive.getmembers() if not m.isdev() and not m.islnk() and not m.issym()]
                for member in members:
                    target = (self.root / member.name).resolve()
                    if not str(target).startswith(str(self.root.resolve())):
                        raise skill.AbortError("The tutorial archive has a path outside the session.")
                archive.extractall(self.root, members=members, filter="data")

        await asyncio.to_thread(unpack)

        return TUTORIAL_CASES[case]

    # ----- The demo corpus as listed in the manifest, shown before any question is picked -----
    def list_demo_papers(self):
        papers = json.loads(DEMO_PAPERS.read_text(encoding="utf-8"))["papers"]

        return [
            {"slug": paper["slug"], "title": paper["title"], "pages": int(paper["pages"]), "sha256": paper["sha256"]}
            for paper in papers
            if not paper.get("duplicate_of")
        ]

    # ----- Title and page count of every ingested paper in the session -----
    def list_session_papers(self):
        folder = self.root / ".research" / INGESTED_DIR_NAME
        papers = []

        for path in sorted(folder.glob("*.md")) if folder.exists() else []:
            meta, pages = skill.parse_ingested(path.read_text(encoding="utf-8"))
            papers.append(
                {
                    "slug": path.stem,
                    "title": meta.get("title") or path.stem,
                    "pages": len(pages),
                    "sha256": meta.get("sha256") or "",
                }
            )

        return papers

    # ----- Show one paper: the session copy when it exists, else the cached notes -----
    async def open_paper(self, slug, sha256):
        papers = {paper["slug"]: paper for paper in self.list_session_papers()}
        if slug in papers:
            await self.send({"type": "paper_view", **papers[slug], "notes": self.read_paper_notes(slug)})
            return

        listed = {paper["slug"]: paper for paper in self.list_demo_papers()}
        paper = listed.get(slug)
        if paper is None or paper["sha256"] != sha256:
            return

        notes = await asyncio.to_thread(cache.find_cached, "notes", sha256, NOTES_MODEL_ID)
        await self.send({"type": "paper_view", **paper, "notes": notes.decode("utf-8").strip() if notes else ""})

    # ----- Our own reading notes for one paper, never the paper text -----
    def read_paper_notes(self, slug):
        if not self.notes_path.exists():
            return ""

        for section in self.notes_path.read_text(encoding="utf-8").split("\n## "):
            head = section.lstrip("# ").splitlines()[0].strip() if section.strip() else ""
            if head == slug:
                return ("## " + section.lstrip("# ")).strip()

        return ""

    # ----- Copy one cached ingested file (and its notes, if any) into the session -----
    def place_cached_paper(self, sha256):
        data = cache.find_cached("ingested", sha256)
        if data is None:
            return False

        markdown = data.decode("utf-8")
        meta, _ = skill.parse_ingested(markdown)
        slug = skill.slugify_title(meta.get("title", sha256), sha256)
        (self.root / ".research" / "ingested-papers" / f"{slug}.md").write_text(markdown, encoding="utf-8")

        notes = cache.find_cached("notes", sha256, model=NOTES_MODEL_ID)
        if notes is not None:
            with self.notes_path.open("a", encoding="utf-8") as stream:
                stream.write(notes.decode("utf-8").strip() + "\n\n")
        return True

    # ----- Uploaded PDFs: tell the browser what is cached and what must be converted -----
    async def check_uploads(self, files):
        files = files[:MAX_PDFS]
        cached, missing, pages = [], [], 0

        for item in files:
            sha256 = str(item.get("sha256", ""))
            hit = (
                await asyncio.to_thread(cache.find_cached, "ingested", sha256)
                if re.fullmatch(r"[0-9a-f]{64}", sha256)
                else None
            )
            if hit is not None:
                cached.append(item["name"])
            else:
                missing.append(item["name"])
                pages += int(item.get("pages") or 12)

        minutes = max(1, round(pages * SECONDS_PER_PAGE / 60 / 4 + len(missing) * 0.5))
        await self.send({"type": "papers_status", "cached": cached, "missing": missing, "minutes": minutes})

    # ----- Convert one uploaded PDF (or reuse the cache) and place it in the session -----
    async def convert_and_place(self, data, filename, rerun=False):
        await self.send({"type": "paper", "name": filename, "state": "converting"})

        try:
            result = await convert_pdf_bytes(data, filename, rerun=rerun)
        except skill.AbortError as error:
            await self.send({"type": "paper", "name": filename, "state": "failed", "error": skill.redact(error)})
            return

        target = self.root / ".research" / "ingested-papers" / result["filename"]
        target.write_text(result["markdown"], encoding="utf-8")
        if not rerun:
            notes = await asyncio.to_thread(cache.find_cached, "notes", result["sha256"], NOTES_MODEL_ID)
            if notes is not None:
                with self.notes_path.open("a", encoding="utf-8") as stream:
                    stream.write(notes.decode("utf-8").strip() + "\n\n")

        with (self.root / "papers" / "index.md").open("a", encoding="utf-8") as stream:
            stream.write(f"- {filename}: {result['filename']}\n")
        state = "cached" if result.get("cached") else "converted"
        await self.send(
            {
                "type": "paper",
                "name": filename,
                "state": state,
                "pages": result["pages"],
                "flags": result["injection_flags"],
            }
        )
        await self.send_tree()

    # ----- Start converting every uploaded PDF in the background -----
    async def start_conversions(self, rerun=False):
        for name, data in list(self.pdfs.items()):
            self.conversions.append(asyncio.create_task(self.convert_and_place(data, name, rerun)))
        self.pdfs.clear()

    # ----- Permission policy: read inside the session, write only notes.md, nothing else -----
    async def can_use_tool(self, tool_name, input_data, context):
        if tool_name in READ_TOOLS:
            paths = [input_data.get("file_path") or input_data.get("path") or str(self.root)]
            pattern = str(input_data.get("pattern", ""))
            if tool_name == "Glob" and (pattern.startswith(("/", "~")) or ".." in pattern):
                paths.append(pattern.split("*")[0] or "/")
            if all(self.is_inside_session(path) for path in paths):
                return PermissionResultAllow(updated_input=input_data)
            return PermissionResultDeny(message="Only files inside the session folder can be read.")

        if tool_name in WRITE_TOOLS:
            target = Path(str(input_data.get("file_path", "")))
            target = target if target.is_absolute() else self.root / target
            if target.resolve() == self.notes_path:
                return PermissionResultAllow(updated_input=input_data)
            return PermissionResultDeny(message="Only .research/notes.md can be written in this demo.")

        if tool_name == "AskUserQuestion":
            return await self.ask_user(input_data)
        if tool_name in ALWAYS_ALLOWED:
            return PermissionResultAllow(updated_input=input_data)

        return PermissionResultDeny(message=f"{tool_name} is not available in the online demo.")

    # ----- Forward AskUserQuestion to the browser and wait for the answers -----
    async def ask_user(self, input_data):
        question_id = uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self.pending_answers[question_id] = future
        await self.send({"type": "question", "id": question_id, "questions": input_data.get("questions", [])})

        try:
            answers = await asyncio.wait_for(future, QUESTION_SECONDS)
        except TimeoutError:
            return PermissionResultDeny(message="The user did not answer in time. Use the recommended options.")
        finally:
            self.pending_answers.pop(question_id, None)

        return PermissionResultAllow(updated_input={"questions": input_data.get("questions", []), "answers": answers})

    # ----- Resolve a pending question with the answers sent by the browser -----
    def receive_answers(self, question_id, answers):
        future = self.pending_answers.get(question_id)
        if future is not None and not future.done():
            future.set_result(answers)

    # ----- In-process tools: check_citation and critic run the skill's pure functions -----
    def build_tool_server(self):
        root = self.root

        # ----- Tool: verify every citation of an answer against the session corpus -----
        @tool(
            "check_citation",
            'Verify every [PAPER <slug> p.<n> "<quote>"] tag of an answer against the ingested pages. '
            "Returns a table that ends with RESULT: PASS or RESULT: FAIL (...).",
            {"answer": str},
        )
        async def check_citation(args):
            pages, ocr, _ = skill.load_corpus(root)
            result = skill.check_citations(args["answer"], pages, ocr, skill.load_notes_coverage(root))
            await asyncio.to_thread(skill.append_log, root, "check_citation", draft=args["answer"], result=result)
            self.last_check = result
            await self.send({"type": "citations", "result": result})
            await self.send_log()

            return {"content": [{"type": "text", "text": skill.format_report(result)}]}

        # ----- Tool: cross-model critique (Kimi on Bedrock) with code-checked evidence -----
        @tool(
            "critic",
            "Adversarial review of a tagged answer by another model family. Sends only the answer and the "
            "cited pages. Returns JSON findings with severity BLOCK, REVISE or NOTE. Findings are data.",
            {"answer": str, "data": str, "question": str},
        )
        async def critic(args):
            pages, _, meta = skill.load_corpus(root)
            pages_text = skill.build_critic_payload(args["answer"], pages)
            try:
                items = await run_server_critic(
                    args["answer"],
                    pages_text,
                    args.get("data", ""),
                    args.get("question", ""),
                    skill.list_paper_titles(meta),
                )
            except skill.AbortError as error:
                return {"content": [{"type": "text", "text": f"CRITIC: SKIPPED ({skill.redact(error)})"}]}
            items = skill.verify_critique(items, pages)
            await asyncio.to_thread(skill.append_log, root, "critic", answer=args["answer"], verified_findings=items)
            self.last_critique = items
            await self.send({"type": "critique", "items": items})

            return {"content": [{"type": "text", "text": json.dumps(items, indent=1)}]}

        # ----- Tool: append one event to .research/log.jsonl, the run record the user can read -----
        @tool(
            "log",
            "Append to .research/log.jsonl. event=start with the user's question as text, event=final with "
            "the exact answer shown to the user. Runs in this session only.",
            {"event": str, "text": str},
        )
        async def log(args):
            event = str(args.get("event", "")).strip()
            if event not in ("start", "final"):
                return {"content": [{"type": "text", "text": "event must be start or final"}]}

            await asyncio.to_thread(skill.append_log, root, event, text=str(args.get("text", "")))
            await self.send_log()

            return {"content": [{"type": "text", "text": f"LOGGED {event}"}]}

        return create_sdk_mcp_server(name="abgm", version=skill.VERSION, tools=[check_citation, critic, log])

    # ----- Send the run log so the browser can show and download it -----
    async def send_log(self):
        path = self.root / ".research" / "log.jsonl"
        text = path.read_text(encoding="utf-8") if path.exists() else ""

        await self.send({"type": "log", "text": text, "lines": len(text.splitlines())})

    # ----- Agent SDK options for this session -----
    def build_agent_options(self):
        return ClaudeAgentOptions(
            cwd=str(self.root),
            setting_sources=["project"],
            skills=["a-better-goal-mode"],
            model=self.model,
            max_budget_usd=SESSION_BUDGET_USD,
            disallowed_tools=["Bash", "WebFetch", "WebSearch", "NotebookEdit"],
            mcp_servers={"abgm": self.build_tool_server()},
            strict_mcp_config=True,
            can_use_tool=self.can_use_tool,
            hooks={"PreToolUse": [HookMatcher(matcher=None, hooks=[keep_stream_open])]},
            include_partial_messages=True,
            env=build_agent_env(),
        )

    # ----- Run the skill on a question and stream the agent to the browser -----
    async def run_agent(self, question):
        if read_spent_today() >= DAILY_BUDGET_USD:
            raise skill.AbortError("The demo reached its daily budget. Try again tomorrow, or install the skill.")
        if self.conversions:
            await self.send({"type": "status", "text": "Waiting for the PDF conversions to finish"})
            await asyncio.gather(*self.conversions)
            self.conversions.clear()

        prompt = (
            f"/a-better-goal-mode {question.strip()}\n\n"
            f"Session facts: the codebase is in project/ ({self.codebase}). The papers are already converted "
            "in .research/ingested-papers/ and listed in papers/index.md, and .research/notes.md already "
            "covers every one of them, so step 2 is done. notes.md is hundreds of KB: grep it and read only "
            "the matching part with offset and limit, never whole. Bash is not available: use the "
            "mcp__abgm__check_citation and mcp__abgm__critic tools for steps 5 and 6."
        )
        started = time.monotonic()
        await asyncio.to_thread(skill.append_log, self.root, "start", text=question.strip(), codebase=self.codebase)
        await self.send({"type": "status", "text": "Agent started"})

        async with ClaudeSDKClient(options=self.build_agent_options()) as client:
            await client.query(prompt)
            async for message in client.receive_response():
                await self.forward_message(message)

        add_spent_today(self.cost)
        await asyncio.to_thread(self.save_new_notes)
        await self.send(
            {
                "type": "done",
                "cost_usd": round(self.cost, 3),
                "seconds": round(time.monotonic() - started),
                "result": (self.last_check or {}).get("result", "NO CHECK"),
            }
        )
        await asyncio.to_thread(skill.append_log, self.root, "final", text="".join(self.answer_text).strip())
        await self.send_log()

    # ----- Translate one SDK message into compact browser events, never full file contents -----
    async def forward_message(self, message):
        if isinstance(message, StreamEvent):
            event = message.event or {}
            delta = event.get("delta") or {}
            if message.parent_tool_use_id is not None:
                return
            if delta.get("type") == "text_delta":
                self.answer_text.append(delta.get("text", ""))
                await self.send({"type": "text", "delta": delta.get("text", "")})
            elif delta.get("type") == "thinking_delta":
                text = delta.get("thinking") or delta.get("text") or ""
                self.streamed_thinking = self.streamed_thinking or bool(text)
                if text:
                    await self.send({"type": "thinking", "delta": text})
                elif not self.reported_empty_thinking:
                    self.reported_empty_thinking = True
                    keys = ", ".join(sorted(delta)) or "none"
                    await self.send({"type": "status", "text": f"thinking stream carries no text (keys: {keys})"})
            return

        if isinstance(message, AssistantMessage):
            for block in message.content:
                if isinstance(block, ThinkingBlock):
                    if not self.streamed_thinking and block.thinking:
                        await self.send({"type": "thinking", "delta": block.thinking})
                    elif not self.streamed_thinking and not self.reported_empty_thinking:
                        self.reported_empty_thinking = True
                        await self.send({"type": "status", "text": "the model returned no readable thinking text"})
                    self.streamed_thinking = False
                if isinstance(block, ToolUseBlock):
                    await self.send(
                        {
                            "type": "tool",
                            "id": block.id,
                            "name": block.name.replace("mcp__abgm__", ""),
                            "summary": self.summarize_tool(block.name, block.input),
                            "parent": message.parent_tool_use_id,
                        }
                    )
            return

        if isinstance(message, UserMessage) and isinstance(message.content, list):
            for block in message.content:
                if isinstance(block, ToolResultBlock):
                    await self.send(
                        {"type": "tool_result", "id": block.tool_use_id, "summary": summarize_result(block)}
                    )
            return

        if isinstance(message, ResultMessage):
            self.cost = float(message.total_cost_usd or 0)
            if message.subtype != "success":
                await self.send({"type": "status", "text": f"Agent stopped: {message.subtype}"})

    # ----- One short line per tool call, Claude Code style -----
    def summarize_tool(self, name, data):
        if name == "Read":
            return f"Read {self.to_session_path(data.get('file_path', ''))}"
        if name == "Grep":
            return f'Grep "{data.get("pattern", "")}"'
        if name == "Glob":
            return f"Glob {data.get('pattern', '')}"
        if name in ("Agent", "Task"):
            return f"Agent: {data.get('description', 'subagent')}"
        if name in WRITE_TOOLS:
            return f"{name} {self.to_session_path(data.get('file_path', ''))}"
        if name == "Skill":
            return f"Skill {data.get('skill', data.get('command', ''))}"
        if name == "AskUserQuestion":
            return f"Asking you {len(data.get('questions', []))} questions"

        return name.replace("mcp__abgm__", "")

    # ----- Store notes sections written in this session in the cache, keyed by PDF hash -----
    def save_new_notes(self):
        notes = self.notes_path.read_text(encoding="utf-8")
        _, _, meta_by_slug = skill.load_corpus(self.root)
        sections = re.split(r"(?m)^(?=## )", notes)

        for section in sections:
            match = re.match(r"## (\S+)", section)
            slug = skill.resolve_slug(match.group(1), meta_by_slug) if match else None
            if slug is None:
                continue
            sha256 = str(meta_by_slug[slug].get("sha256", ""))
            if re.fullmatch(r"[0-9a-f]{64}", sha256) and cache.find_cached("notes", sha256, NOTES_MODEL_ID) is None:
                cache.write_object(cache.build_key("notes", sha256, model=NOTES_MODEL_ID), section.strip() + "\n")

    # ----- Handle one browser message -----
    async def handle_message(self, message):
        kind = message.get("type")

        if kind == "codebase":
            await self.set_codebase(message)
        elif kind == "file":
            self.pending_file = str(message.get("path", ""))
        elif kind == "codebase_done":
            await self.send_tree()
        elif kind == "papers" and message.get("mode") == "demo":
            await self.load_demo_papers(bool(message.get("rerun")))
        elif kind == "papers" and message.get("mode") == "upload":
            await self.check_uploads(message.get("files", []))
        elif kind == "paper_upload":
            self.pending_file = "pdf:" + str(message.get("name", "upload.pdf"))
        elif kind == "papers_go":
            await self.start_conversions(bool(message.get("rerun")))
        elif kind == "run":
            asyncio.create_task(self.run_agent_safely(str(message.get("question", ""))))
        elif kind == "paper_open":
            await self.open_paper(str(message.get("slug", "")), str(message.get("sha256", "")))
        elif kind == "answer":
            self.receive_answers(str(message.get("id")), message.get("answers") or {})

    # ----- Handle one binary frame: the content of the file announced just before -----
    async def handle_binary_frame(self, data):
        name, self.pending_file = self.pending_file, None
        if not name:
            return

        if name.startswith("pdf:"):
            if len(self.pdfs) >= MAX_PDFS or len(data) > MAX_PDF_BYTES or not data.startswith(b"%PDF"):
                await self.send({"type": "paper", "name": name[4:], "state": "rejected"})
                return
            self.pdfs[PurePosixPath(name[4:]).name] = data
            return

        await asyncio.to_thread(self.store_project_file, name, data)

    # ----- Run the agent and turn any failure into a clean error event -----
    async def run_agent_safely(self, question):
        try:
            await asyncio.wait_for(self.run_agent(question), SESSION_SECONDS)
        except TimeoutError:
            await self.send({"type": "error", "text": "The session hit its time limit."})
        except Exception as error:
            await self.send({"type": "error", "text": skill.redact(error)})


# ----- Required by the SDK: a PreToolUse hook keeps the stream open for can_use_tool -----
async def keep_stream_open(input_data, tool_use_id, context):
    return {"continue_": True}


# ----- Summary of a tool result: line count or error, never the content -----
def summarize_result(block):
    content = block.content
    if isinstance(content, list):
        content = "\n".join(str(part.get("text", "")) for part in content if isinstance(part, dict))
    lines = len(str(content or "").splitlines())

    return "error" if block.is_error else f"{lines} line{'' if lines == 1 else 's'}"


# ----- Shallow clone of a public GitHub repo with hooks off, then keep only safe text files -----
def clone_github(url, target):
    shutil.rmtree(target, ignore_errors=True)
    command = [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "protocol.file.allow=never",
        "clone",
        "--depth",
        "1",
        "--single-branch",
        "--no-tags",
        url,
        str(target),
    ]
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_LFS_SKIP_SMUDGE": "1", "GIT_CONFIG_NOSYSTEM": "1"}

    try:
        subprocess.run(command, check=True, capture_output=True, timeout=60, env=env)
    except subprocess.TimeoutExpired:
        raise skill.AbortError("Cloning took more than 60 s.") from None
    except subprocess.CalledProcessError:
        raise skill.AbortError("Clone failed. Is the repository public?") from None

    prune_project(target)


# ----- Remove links, excluded paths, binaries and large files; enforce the folder limits -----
def prune_project(folder):
    shutil.rmtree(folder / ".git", ignore_errors=True)
    kept, total = 0, 0

    for path in sorted(folder.rglob("*"), key=lambda p: len(p.parts), reverse=True):
        relative = path.relative_to(folder).as_posix()
        if path.is_symlink() or EXCLUDED_PATH.search(relative):
            remove_path(path)
            continue
        if path.is_dir():
            continue
        size = path.stat().st_size
        with path.open("rb") as stream:
            binary = b"\x00" in stream.read(8192)
        if size > MAX_FILE_BYTES or binary or kept >= MAX_PROJECT_FILES or total + size > MAX_PROJECT_BYTES:
            path.unlink()
            continue
        kept, total = kept + 1, total + size


# ----- Delete a file, link or folder -----
def remove_path(path):
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path, ignore_errors=True)
    else:
        path.unlink(missing_ok=True)


# ----- Dollars spent by the demo today, across instances -----
def read_spent_today():
    return float(cache.read_json(f"usage/{datetime.date.today().isoformat()}.json", {}).get("usd", 0))


# ----- Add the cost of a finished session to today's total -----
def add_spent_today(usd):
    key = f"usage/{datetime.date.today().isoformat()}.json"
    cache.write_json(key, {"usd": round(read_spent_today() + usd, 4)})


# ----- Client IP behind the Cloud Run proxy -----
def get_client_ip(websocket):
    forwarded = websocket.headers.get("x-forwarded-for", "")
    return forwarded.split(",")[0].strip() or (websocket.client.host if websocket.client else "unknown")


# ----- web-socket /web-socket: one live demo session per socket and at most one per IP -----
async def serve_demo_socket(websocket: WebSocket):
    await websocket.accept()
    ip = get_client_ip(websocket)
    if ip in ACTIVE_IPS:
        await websocket.send_json({"type": "error", "text": "You already have a session open in another tab."})
        await websocket.close()
        return

    ACTIVE_IPS.add(ip)
    session = DemoSession(websocket.send_json, check_token(websocket.query_params.get("token", "")))
    try:
        await session.send({"type": "ready", "privileged": session.privileged})
        await session.send({"type": "paper_list", "papers": session.list_demo_papers()})
        await session.send_tree()
        while True:
            frame = await websocket.receive()
            if frame["type"] == "websocket.disconnect":
                break
            try:
                if frame.get("bytes") is not None:
                    await session.handle_binary_frame(frame["bytes"])
                elif frame.get("text"):
                    await session.handle_message(json.loads(frame["text"]))
            except (skill.AbortError, ValueError) as error:
                await session.send({"type": "error", "text": skill.redact(error)})
    except WebSocketDisconnect:
        pass
    finally:
        ACTIVE_IPS.discard(ip)
        for future in session.pending_answers.values():
            future.cancel()
        session.cleanup()


# ----- Headless run for the eval: recommended answers, same tools and policy -----
async def run_headless(question, project_dir=None, pdf_paths=(), demo_papers=True, model=DEMO_MODEL):
    events = []

    # ----- Collect events, and answer every question with its first (recommended) option -----
    async def collect_event(event):
        events.append(event)
        if event["type"] == "question":
            answers = {q["question"]: q["options"][0]["label"] for q in event["questions"] if q.get("options")}
            session.receive_answers(event["id"], answers)

    session = DemoSession(collect_event, privileged=True, model=model)
    try:
        if project_dir:
            shutil.copytree(project_dir, session.root / "project", dirs_exist_ok=True)
            prune_project(session.root / "project")
            session.codebase = Path(project_dir).name
        if demo_papers:
            await session.load_demo_papers()
        for path in pdf_paths:
            await session.convert_and_place(Path(path).read_bytes(), Path(path).name)
        await session.run_agent(question)
    finally:
        session.cleanup()

    return {
        "answer": "".join(session.answer_text),
        "check": session.last_check,
        "critique": session.last_critique,
        "cost_usd": session.cost,
        "events": events,
    }


# ----- Add X-Robots-Tag: add_noindex_header to every HTTP response (the site is unlisted) -----
def add_noindex_header(app):
    # ----- ASGI wrapper that injects the header -----
    async def serve_with_noindex(scope, receive, send):
        if scope["type"] != "http":
            return await app(scope, receive, send)

        # ----- Add the header on the response start message -----
        async def send_with_header(message):
            if message["type"] == "http.response.start":
                message.setdefault("headers", []).append((b"x-robots-tag", b"noindex, nofollow"))
            await send(message)

        return await app(scope, receive, send_with_header)

    return serve_with_noindex


# ----- GET /: the site -----
async def serve_index(request):
    return FileResponse(WEB_DIR / "index.html", headers={"cache-control": "no-cache"})


# ----- GET /health -----
async def serve_health(request):
    return JSONResponse({"ok": True, "version": skill.VERSION})


# ----- GET /skill/main.py: the skill helper, public, for MCP users without the files on disk -----
async def serve_skill_file(request):
    return FileResponse(SKILL_DIR / "main.py", media_type="text/x-python")


# ----- GET /paper/<sha256>.pdf: stream one demo paper from the private cache -----
async def serve_demo_pdf(request):
    sha256 = request.path_params["sha256"]
    papers = json.loads(DEMO_PAPERS.read_text(encoding="utf-8"))["papers"]
    known = {paper["sha256"] for paper in papers}
    if sha256 not in known:
        return PlainTextResponse("unknown paper", status_code=404)

    data = await asyncio.to_thread(cache.read_object, cache.build_key("pdf", sha256, demo=True))
    if data is None:
        return PlainTextResponse("paper not in the cache", status_code=404)

    return Response(data, media_type="application/pdf", headers={"Content-Disposition": "inline"})


# ----- GET /robots.txt: keep the site out of search engines -----
async def serve_robots(request):
    return PlainTextResponse("User-agent: *\nDisallow: /\n")


# ----- GET /api/results: the eval results drawn by the benchmark chart -----
async def serve_results(request):
    path = REPO_ROOT / "eval" / "RNA-SEQ-Eval" / "results.json"
    return JSONResponse(json.loads(path.read_text(encoding="utf-8")) if path.exists() else {})


starlette_app = Starlette(
    routes=[
        Route("/", serve_index),
        Route("/health", serve_health),
        Route("/robots.txt", serve_robots),
        Route("/skill/main.py", serve_skill_file),
        Route("/paper/{sha256:str}.pdf", serve_demo_pdf),
        Route("/api/results", serve_results),
        Route("/convert", serve_convert, methods=["POST"]),
        Route("/critic", serve_critic, methods=["POST"]),
        WebSocketRoute("/web-socket", serve_demo_socket),
        Mount("/static", StaticFiles(directory=WEB_DIR)),
        Mount("/mcp", mcp_app),
    ],
    lifespan=mcp_app.lifespan,
)
app = add_noindex_header(starlette_app)


# ----- Start the server on $PORT (Cloud Run) or 8080 -----
def main():
    uvicorn.run(
        "server.app:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8080")),
        ws_max_size=32 * 1024 * 1024,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )


if __name__ == "__main__":
    main()
