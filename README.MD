![A better goal mode](web/media/readme-banner.jpeg)

A skill for Claude Code and Codex that helps you tackle hard research problems and grounds every answer in
the papers you give it. It converts your PDFs, reads every page (for real) and  writes an answer based on the SOTA papers.

**Live demo: https://abettergoalmode.cloud.run**

## How to install it

<img src="web/media/logos/claude-code.png" width="16" align="absmiddle"> **Claude Code.** It asks you for one key and keeps it in your system keychain.

```
/plugin marketplace add lucabarattini/a-better-goal-mode
/plugin install a-better-goal-mode@lucabarattini
```

<img src="web/media/logos/codex.png" width="16" align="absmiddle"> **Codex.** The third line saves your keys once, in your own terminal.

```
codex plugin marketplace add lucabarattini/a-better-goal-mode
codex plugin add a-better-goal-mode@lucabarattini
curl -fsSL https://abettergoalmode.cloud.run/skill/main.py -o /tmp/abgm.py && python3 /tmp/abgm.py setup
```

<img src="web/media/logos/antigravity.png" width="16" align="absmiddle"> **Antigravity.**

```
npx skills add lucabarattini/a-better-goal-mode -a antigravity
curl -fsSL https://abettergoalmode.cloud.run/skill/main.py -o /tmp/abgm.py && python3 /tmp/abgm.py setup
```

One key is enough for the critic: Bedrock, Kimi or DeepSeek. Datalab is optional, for the PDFs.

## Three tasks for the grader

**1. See what the model read (20 s).**

1. Open https://abettergoalmode.cloud.run and click **Try it**.
2. Click any of the 21 papers in the left column.
3. Read the **Paper** tab: page count, sections with page ranges, method, thresholds, limits. These are
   the notes the agent wrote while reading that paper, page by page.

**2. Ask about the papers (about 5 min).**

1. Click the third suggested question on the right.
2. Press Enter.
3. Watch the answer arrive with numbered references and exact quotes.
4. Check the bottom panel: `RESULT: PASS` under **Citations**, the second model's findings under
   **Critique**, the run record under **Log**.

**3. Run it on a real codebase (about 10 min, I know is a bit but complex questions are hard to answer and require some thinking, also for LLMs).**

1. Click **QUESTION #1**. It loads a cut-down RNA-seq project, the 21 papers and the question.
2. Press Enter.
3. Answer the three to five multiple-choice questions it asks you. The recommended option is already
   selected, so you can just send them.
4. Wait for the answer. Before you see it, every quote is verified in code and the draft goes through
   the critic.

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
