![A better goal mode](web/media/readme-banner.jpeg)

# a-better-goal-mode

A skill for Claude Code and Codex that tackles hard research problems and grounds every answer in
the papers you give it. It converts your PDFs, reads every page, asks you the questions it cannot
answer on its own, writes an answer where each claim carries an exact quote, verifies every quote
in code, and has a second model from another family attack the result before you see it.

**Live demo: https://abettergoalmode.cloud.run**

Install it in your own agent from the Install section of that page.

## Three tasks for the grader

**1. See what the model read (20 s).** Open https://abettergoalmode.cloud.run, click **Try it**,
then click any of the 21 papers in the left column. The **Paper** tab shows its page count and the
reading notes the agent wrote during ingestion: sections with page ranges, method, thresholds, limits.

**2. Ask about the papers (about 5 min).** Click the third suggested question on the right and press
Enter. You get the answer with numbered references and exact quotes, then `RESULT: PASS` under
**Citations**, the second model's findings under **Critique**, and the run record under **Log**.

**3. Run it on a real codebase (about 10 min, longer than the grading window).** Click **QUESTION #1**
and press Enter. The agent loads a cut-down RNA-seq project, asks you three to five multiple-choice
questions, then verifies and critiques its draft before answering. A finished run is in the video.

## Concepts used

| Concept | Group | Where |
|---|---|---|
| Generator/Critic | Multi-Agent | `skills/a-better-goal-mode/main.py` (`run_critic`, `verify_critique`), `server/critic.py`: Kimi K3 reviews Claude, and every quote the critic gives is checked against the pages. |
| Parallel fan-out | Multi-Agent | `skills/a-better-goal-mode/SKILL.md` step 2: one subagent per paper, looping on `coverage` until every page is covered. |
| Your own MCP server | Coding Agents | `server/mcp_setup.py` serves the skill over MCP; `main.py mcp` is the local stdio server the plugin starts, so keys never reach the model. |
| Human-in-the-loop | Tools and Harnesses | `SKILL.md` step 3, `DemoSession.ask_user` in `server/app.py`: it must ask before it answers. |
| Guardrails | Tools and Harnesses | `can_use_tool` in `server/app.py`, `scan_injection` and `check_citations` in `main.py`: a quote that does not match the page fails the answer. |

## Run it locally

```
uv sync
uv run abgm-server
```
