![A better goal mode](web/media/readme-banner.jpeg)

A skill for Claude Code and Codex that helps you tackle hard research problems and grounds every answer in
the papers you give it. It converts your PDFs, reads every page (for real) and writes an answer based on the SOTA papers.

**Live demo: https://abettergoalmode.cloud.run**

## How to install it

<img src="web/media/logos/claude-code.png" width="16" align="absmiddle"> **Claude Code.**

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

One key is enough for the critic: Bedrock, Kimi or DeepSeek. 

Datalab is optional, it's for the PDFs to .md conversion. I've used it.

## How to run it locally

```
uv sync
uv run abgm-server
```


## Three tasks for the grader

**1. See what the model read (20 s).**

1. Open https://abettergoalmode.cloud.run and click **Try it**.
2. Click any of the 21 papers in the left column.
3. Read the **Paper** tab: page count, sections with page ranges, method, thresholds, limits. These are
   the notes the agent wrote while reading that paper, page by page.

**2. Ask about the papers (about 5 min).**

1. Click the third suggested question on the right.
2. Press Enter.
3. Watch the answer arrive with precise references and quotes from the ingested papers.
4. Now move to the bottom panel. It has three tabs: **Citations**, which shows every quote with the paper and the page it comes from, **Critique**, which holds what Kimi or DeepSeek sent back, and **Log**, the raw JSON record of the run.

**3. Run it on a real codebase (about 10 min, I know is a bit but complex questions are hard to answer and require some thinking, also for LLMs).**

1. Click **QUESTION #1**. It loads a real RNA-seq project I'm working on, the 21 papers and the question.
2. Press Enter.
3. It might ask you some questions. If it does, answer them.
4. Wait for the answer.
5. Enjoy it.

## Concepts used

| Concept | Group | Where |
|---|---|---|
| Generator/Critic | Multi-Agent | `skills/a-better-goal-mode/main.py` (`run_critic`, `verify_critique`), `server/critic.py`: Kimi K3 reviews Claude, and every quote the critic gives is checked against the pages. |
| Parallel fan-out | Multi-Agent | `skills/a-better-goal-mode/SKILL.md` step 2: one subagent per each paper, working towards the goal of reading every page. |
| Your own MCP server | Coding Agents | `server/mcp_setup.py` serves the skill over MCP, and `main.py mcp` is the local stdio server the plugin starts, so your keys never reach the model. |
| Human-in-the-loop | Tools and Harnesses | `SKILL.md` step 3 and `DemoSession.ask_user` in `server/app.py`: it has to ask before it answers. |
| Guardrails | Tools and Harnesses | `can_use_tool` in `server/app.py` keeps the agent inside the session folder and lets it write one file only; `scan_injection` in `main.py` flags any instruction hidden in a paper; `check_citations` compares every quote with the page it claims, and one mismatch fails the whole answer. |