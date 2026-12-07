const EXCLUDED_PATH = /(^|\/)(\.git|node_modules|\.venv|venv|__pycache__|\.research|\.claude|\.agents)(\/|$)|(^|\/)\.env[^/]*$|\.(pem|key|p12|pfx)$|(^|\/)id_[^/]*$|(^|\/)credentials[^/]*$/i;
const BINARY_SUFFIX = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|bz2|xz|7z|tar|bam|sam|cram|fastq|fq|fasta|fa|h5|hdf5|rds|rdata|pkl|pickle|npy|npz|parquet|feather|so|dylib|dll|exe|bin|whl|jar|class|o|a|mp4|mov|mp3|wav|woff2?|ttf|otf|sqlite|db)$/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PROJECT_BYTES = 50 * 1024 * 1024;
const MAX_PROJECT_FILES = 3000;
const MAX_PDFS = 25;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const SVG_NS = "http://www.w3.org/2000/svg";
const ROW_HEIGHT = 32;
const TRUNK_X = 12.5;
const BEND = 6;
const BRANCH_END_X = 28;

const ICONS = {
  file: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  doc: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M6 8h4M6 10.5h4"/>',
  code: '<path d="M6 5 3 8l3 3M10 5l3 3-3 3"/>',
  folder: '<path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/>',
  chevron: '<path d="M6 4l4 4-4 4"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>',
  glob: '<path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m9.7 10.7 1.3 1.3"/>',
  bot: '<rect x="3" y="5" width="10" height="7.5" rx="2"/><path d="M8 2.5V5M6 8.5h.01M10 8.5h.01"/>',
  pen: '<path d="M10.5 3 13 5.5 6 12.5H3.5V10z"/>',
  sparkle: '<path d="M8 2.5l1.4 3.1 3.1 1.4-3.1 1.4L8 11.5 6.6 8.4 3.5 7l3.1-1.4z"/>',
  check: '<circle cx="8" cy="8" r="5.5"/><path d="m5.6 8.1 1.6 1.6 3.2-3.4"/>',
  scale: '<path d="M8 3v10M4 13h8M3 6h10M5 6 3 10h4zM11 6l-2 4h4z"/>',
  ask: '<circle cx="8" cy="8" r="5.5"/><path d="M6.6 6.4a1.5 1.5 0 1 1 2.1 1.4c-.5.2-.7.6-.7 1.1M8 11h.01"/>',
  list: '<path d="M6 4.5h7M6 8h7M6 11.5h7M3 4.5h.01M3 8h.01M3 11.5h.01"/>',
  tool: '<path d="M10 3a3 3 0 0 0-2.8 4L3 11.2 4.8 13 9 8.8A3 3 0 0 0 13 6l-1.8 1.2-1.4-1.4L11 4a3 3 0 0 0-1-1z"/>',
  brain: '<path d="M6 3.5a2 2 0 0 0-2 2 2 2 0 0 0-1 3.5 2 2 0 0 0 2 3h1V3.5zM10 3.5a2 2 0 0 1 2 2 2 2 0 0 1 1 3.5 2 2 0 0 1-2 3h-1V3.5z"/>',
};
const TOOL_ICON = {
  Read: "file",
  Grep: "search",
  Glob: "glob",
  Agent: "bot",
  Task: "bot",
  Write: "pen",
  Edit: "pen",
  Skill: "sparkle",
  check_citation: "check",
  critic: "scale",
  AskUserQuestion: "ask",
  TodoWrite: "list",
};

const state = {
  socket: null,
  running: false,
  codebase: "",
  papers: "",
  turn: null,
  group: null,
  thought: null,
  answer: null,
  working: null,
  rows: new Map(),
  agentRows: new Map(),
  openDirs: new Set(["project", "papers", ".research"]),
  citationStatus: new Map(),
  pendingPdfs: [],
};

const $ = (id) => document.getElementById(id);

// ----- Open the WebSocket session, passing the evaluator token from the page URL if present -----
function connect() {
  const token = new URLSearchParams(location.search).get("token") || "";
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${location.host}/web-socket?token=${encodeURIComponent(token)}`);
  socket.binaryType = "arraybuffer";

  socket.onopen = () => setStatus("Connected");
  socket.onclose = () => setStatus("Disconnected. Reload to start a new session.");
  socket.onmessage = (event) => handleEvent(JSON.parse(event.data));
  state.socket = socket;
}

// ----- Send one JSON message on the session socket -----
function sendJson(message) {
  state.socket.send(JSON.stringify(message));
}

// ----- Show the session state in the composer -----
function setStatus(text) {
  $("session-state").textContent = text;
}

// ----- Route one server event to its renderer -----
function handleEvent(event) {
  const handlers = {
    ready: () => setStatus(event.privileged ? "Connected with evaluator token" : "Connected"),
    tree: () => renderTree(event.entries, event.total),
    status: () => addStatus(event.text),
    error: () => addError(event.text),
    text: () => appendAnswer(event.delta),
    thinking: () => appendThought(event.delta),
    tool: () => addTool(event),
    tool_result: () => finishTool(event),
    question: () => renderQuestions(event),
    papers_status: () => showConvertDialog(event),
    paper: () => renderPaper(event),
    citations: () => renderCitations(event.result),
    critique: () => renderCritique(event.items),
    done: () => renderDone(event),
  };

  if (handlers[event.type]) handlers[event.type]();
  keepWorkingLast();
}

// ----- Build an inline SVG icon from the static icon set -----
function icon(name, size = 15) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name] || ICONS.tool;
  return svg;
}

// ----- Create an element with a class and optional text -----
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ----- Append a line to the Output panel -----
function logOutput(text) {
  const panel = $("panel-output");
  panel.append(document.createTextNode(`${new Date().toLocaleTimeString()}  ${text}\n`));
  panel.scrollTop = panel.scrollHeight;
}

// ----- The current conversation turn, created on demand -----
function currentTurn() {
  if (!state.turn) {
    $("welcome")?.remove();
    state.turn = el("div", "turn");
    $("trace").append(state.turn);
  }
  return state.turn;
}

// ----- Keep the trace scrolled to the newest content -----
function scrollTrace() {
  const trace = $("trace");
  trace.scrollTop = trace.scrollHeight;
}

// ----- Status line in the trace (while running) and in the Output panel -----
function addStatus(text) {
  logOutput(text);
  if (!state.running) return;

  closeThought();
  currentTurn().append(el("div", "status-line", text));
  scrollTrace();
}

// ----- Error line in the trace and in the Output panel -----
function addError(text) {
  logOutput(`ERROR ${text}`);
  if (!state.running) {
    setStatus(text);
    showPanel("output");
    return;
  }

  closeThought();
  currentTurn().append(el("div", "error-line", text));
  if (state.running && /time limit|budget|stopped/i.test(text)) stopRunning();
  scrollTrace();
}

// ----- Animated "working" indicator kept at the bottom of the turn while the agent runs -----
function keepWorkingLast() {
  if (!state.running) {
    state.working?.remove();
    state.working = null;
    return;
  }

  if (!state.working) {
    state.working = el("div", "working");
    const dots = el("span", "dots");
    dots.append(el("span"), el("span"), el("span"));
    state.working.append(dots, el("span", "label", "Working"));
  }
  currentTurn().append(state.working);
  scrollTrace();
}

// ----- Stream thinking into a collapsible "Thought process" block -----
function appendThought(delta) {
  if (!state.thought) {
    closeGroup();
    const block = el("div", "thought group open");
    const head = el("button", "group-head");
    head.type = "button";
    const label = el("span", "label live", "Thinking");
    head.append(icon("chevron", 12), label);
    const body = el("div", "group-body thought-body");
    head.onclick = () => block.classList.toggle("open");
    block.append(head, body);
    currentTurn().append(block);
    state.thought = { block, label, body, started: Date.now() };
  }

  state.thought.body.textContent += delta;
  state.thought.body.scrollTop = state.thought.body.scrollHeight;
}

// ----- Fold the thinking block and show how long it took -----
function closeThought() {
  if (!state.thought) return;

  const seconds = Math.max(1, Math.round((Date.now() - state.thought.started) / 1000));
  state.thought.label.textContent = `Thought for ${seconds}s`;
  state.thought.label.classList.remove("live");
  state.thought.block.classList.remove("open");
  state.thought = null;
}

// ----- The open group of consecutive tool calls, created on demand -----
function currentGroup() {
  if (!state.group) {
    const block = el("div", "group open");
    const head = el("button", "group-head");
    head.type = "button";
    const label = el("span", "label", "Working");
    head.append(icon("chevron", 12), label);
    const body = el("div", "group-body");
    head.onclick = () => block.classList.toggle("open");
    block.append(head, body);
    currentTurn().append(block);
    state.group = { block, label, body, counts: {}, rows: [] };
  }
  return state.group;
}

// ----- Fold the tool group once the agent moves on to writing -----
function closeGroup() {
  if (!state.group) return;

  state.group.block.classList.remove("open");
  state.group = null;
}

// ----- Short summary of a group: "read 3 files, searched 2 times, ran 4 agents" -----
function groupSummary(counts) {
  const parts = [];
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  if (counts.read) parts.push(`read ${plural(counts.read, "file", "files")}`);
  if (counts.search) parts.push(`searched ${plural(counts.search, "time", "times")}`);
  if (counts.agent) parts.push(`ran ${plural(counts.agent, "agent", "agents")}`);
  if (counts.write) parts.push(`edited ${plural(counts.write, "file", "files")}`);
  if (counts.check) parts.push(`${plural(counts.check, "check", "checks")}`);
  if (counts.other) parts.push(`${plural(counts.other, "step", "steps")}`);
  return parts.join(" \u00b7 ") || "Working";
}

// ----- Category of a tool for the group summary -----
function toolCategory(name) {
  if (name === "Read") return "read";
  if (name === "Grep" || name === "Glob") return "search";
  if (name === "Agent" || name === "Task") return "agent";
  if (name === "Write" || name === "Edit") return "write";
  if (name === "check_citation" || name === "critic") return "check";
  return "other";
}

// ----- Split a server summary like 'Read papers/x.md' into a label and its argument -----
function splitSummary(name, summary) {
  const text = String(summary || name);
  const space = text.indexOf(" ");
  if (name === "Agent" || name === "Task") return ["Agent", text.replace(/^Agent:\s*/, "")];
  if (space === -1) return [text, ""];
  return [text.slice(0, space), text.slice(space + 1).replace(/^"|"$/g, "")];
}

// ----- The rail that connects a tool row to the group: trunk, elbow and branch -----
function railSvg(first) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "rail");
  svg.setAttribute("aria-hidden", "true");
  const branchY = ROW_HEIGHT / 2;
  const bendY = branchY - BEND;

  const trunk = document.createElementNS(SVG_NS, "line");
  trunk.setAttribute("x1", TRUNK_X);
  trunk.setAttribute("x2", TRUNK_X);
  trunk.setAttribute("y1", first ? -10 : 0);
  trunk.setAttribute("y2", bendY);
  const elbow = document.createElementNS(SVG_NS, "path");
  elbow.setAttribute("d", `M${TRUNK_X} ${bendY} Q${TRUNK_X} ${branchY} ${TRUNK_X + BEND} ${branchY} H${BRANCH_END_X}`);
  const next = document.createElementNS(SVG_NS, "line");
  next.setAttribute("x1", TRUNK_X);
  next.setAttribute("x2", TRUNK_X);
  next.setAttribute("y1", bendY);
  next.setAttribute("y2", "100%");
  next.style.display = "none";

  svg.append(trunk, elbow, next);
  return { svg, next };
}

// ----- One tool call: a row hanging from the rail, or activity under its parent agent -----
function addTool(event) {
  if (event.parent && state.agentRows.has(event.parent)) {
    const parent = state.agentRows.get(event.parent);
    parent.count += 1;
    parent.activity.textContent = `${event.summary}  (${parent.count} tool calls)`;
    return;
  }

  closeThought();
  const group = currentGroup();
  const name = event.name || "";
  const [label, arg] = splitSummary(name, event.summary);
  const row = el("div", "tool-row active");
  const rail = railSvg(group.rows.length === 0);
  const iconBox = el("span", "icon");
  iconBox.append(el("span", "spinner"));
  const line = el("div", "tool-line");
  line.append(el("span", "label", label));
  if (arg) {
    const argEl = el("span", "arg", arg);
    argEl.title = arg;
    line.append(argEl);
  }
  row.style.animationDelay = `${Math.min(group.rows.length, 6) * 40}ms`;
  row.append(rail.svg, iconBox, line);

  group.rows.at(-1)?.rail.next.style.setProperty("display", "inline");
  group.rows.push({ rail });
  group.counts[toolCategory(name)] = (group.counts[toolCategory(name)] || 0) + 1;
  group.label.textContent = groupSummary(group.counts);
  group.body.append(row);

  const record = { row, iconBox, line, name };
  state.rows.set(event.id, record);
  if (name === "Agent" || name === "Task") {
    const activity = el("div", "sub-activity", "starting");
    row.append(activity);
    state.agentRows.set(event.id, { activity, count: 0 });
  }
  scrollTrace();
}

// ----- Mark a tool call as finished with its short result -----
function finishTool(event) {
  const record = state.rows.get(event.id);
  if (!record) return;

  const failed = event.summary === "error";
  record.row.classList.remove("active");
  record.row.classList.toggle("failed", failed);
  record.iconBox.replaceChildren(icon(TOOL_ICON[record.name] || "tool"));
  const result = el("span", failed ? "result err" : "result", failed ? "failed" : event.summary);
  record.line.append(result);

  const agent = state.agentRows.get(event.id);
  if (agent) agent.activity.textContent = `done \u00b7 ${agent.count} tool calls`;
}

// ----- Stream the answer text, rendered as light markdown with tag pills -----
function appendAnswer(delta) {
  closeThought();
  closeGroup();
  if (!state.answer) {
    state.answer = { node: el("div", "answer"), raw: "", queued: false };
    currentTurn().append(state.answer.node);
  }

  const answer = state.answer;
  answer.raw += delta;
  if (answer.queued) return;
  answer.queued = true;
  requestAnimationFrame(() => {
    answer.queued = false;
    renderMarkdown(answer.node, answer.raw);
    scrollTrace();
  });
}

// ----- Close the current answer block so the next text starts a new one -----
function closeAnswer() {
  state.answer = null;
}

// ----- Render a small markdown subset (headings, lists, code, paragraphs) with text nodes only -----
function renderMarkdown(node, raw) {
  node.replaceChildren();
  const lines = raw.split("\n");
  let list = null;
  let paragraph = [];
  let fence = null;

  const flush = () => {
    if (paragraph.length) {
      const p = el("p");
      appendInline(p, paragraph.join(" "));
      node.append(p);
      paragraph = [];
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (fence) {
        node.append(fence);
        fence = null;
      } else {
        flush();
        list = null;
        fence = el("pre");
      }
      continue;
    }
    if (fence) {
      fence.textContent += `${line}\n`;
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    const bullet = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/);
    if (heading) {
      flush();
      list = null;
      const h = el(`h${Math.min(heading[1].length + 1, 4)}`);
      appendInline(h, heading[2]);
      node.append(h);
    } else if (bullet) {
      flush();
      if (!list) {
        list = el(/^\s*\d/.test(line) ? "ol" : "ul");
        node.append(list);
      }
      const item = el("li");
      appendInline(item, bullet[1]);
      list.append(item);
    } else if (!line.trim()) {
      flush();
      list = null;
    } else {
      list = null;
      paragraph.push(line.trim());
    }
  }

  flush();
  if (fence) node.append(fence);
}

// ----- Inline markdown: tags as pills, **bold**, `code`, plain text -----
function appendInline(parent, text) {
  const pattern = /\[PAPER\s[^\]]*?["\u201d]\s*\]|\[PAPER\s[^\]]*\]|\[REASONING\]|\[HYPOTHESIS\]|\*\*[^*\n]+\*\*|`[^`\n]+`/g;
  let last = 0;

  for (const match of text.matchAll(pattern)) {
    parent.append(document.createTextNode(text.slice(last, match.index)));
    const token = match[0];
    if (token.startsWith("[PAPER")) parent.append(paperPill(token));
    else if (token === "[REASONING]") parent.append(el("span", "tag reasoning", "reasoning"));
    else if (token === "[HYPOTHESIS]") parent.append(el("span", "tag hypothesis", "hypothesis"));
    else if (token.startsWith("**")) parent.append(el("strong", "", token.slice(2, -2)));
    else parent.append(el("code", "", token.slice(1, -1)));
    last = match.index + token.length;
  }
  parent.append(document.createTextNode(text.slice(last)));
}

// ----- Normalise a quote the way the server compares them (case, quotes, spaces) -----
function normalizeQuote(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[*_$`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// ----- A [PAPER ...] tag as a pill: short title and page, quote on hover, status after the check -----
function paperPill(token) {
  const match = token.match(/\[PAPER\s+(\S+)\s+p{1,2}\.?\s*([\d\s\-\u2010-\u2013]+?)\s*[,:]?\s*["\u201c\u201d](.+?)["\u201c\u201d]\s*\]/s);
  const pill = el("span", "tag paper");
  if (!match) {
    pill.textContent = token.slice(1, -1);
    return pill;
  }

  const words = match[1].replace(/-[0-9a-f]{6}$/i, "").split("-").slice(0, 4).join(" ");
  pill.textContent = `${words} p.${match[2].replace(/\s/g, "")}`;
  pill.dataset.quote = normalizeQuote(match[3]);
  pill.addEventListener("pointermove", (event) => showTooltip(event, `p.${match[2].trim()}`, `"${match[3]}"`));
  pill.addEventListener("pointerleave", hideTooltip);
  applyPillStatus(pill);
  return pill;
}

// ----- Colour a pill by its check_citation status, once known -----
function applyPillStatus(pill) {
  const status = state.citationStatus.get(pill.dataset.quote);
  if (!status) return;

  pill.classList.toggle("verified", status === "VERIFIED");
  pill.classList.toggle("failed", status !== "VERIFIED");
  pill.title = status;
}

// ----- Question cards: the recommended (first) option is preselected with its reason -----
function renderQuestions(event) {
  closeThought();
  closeGroup();
  closeAnswer();
  const card = el("form", "ask-card");
  const head = el("div", "ask-head");
  head.append(icon("ask", 14), document.createTextNode(`The agent asks ${event.questions.length} question${event.questions.length === 1 ? "" : "s"}. The recommended option is preselected.`));
  card.append(head);

  event.questions.forEach((question, index) => {
    const fieldset = el("fieldset");
    const legend = el("legend");
    if (question.header) legend.append(el("span", "header-chip", question.header));
    legend.append(document.createTextNode(question.question));
    fieldset.append(legend);

    question.options.forEach((option, optionIndex) => {
      const label = el("label", "option");
      const input = el("input");
      input.type = question.multiSelect ? "checkbox" : "radio";
      input.name = `q${index}`;
      input.value = option.label;
      input.checked = optionIndex === 0;
      const text = el("span");
      text.append(el("strong", "", option.label), el("span", "why", option.description || ""));
      label.append(input, text);
      fieldset.append(label);
    });

    const other = el("input", "other");
    other.type = "text";
    other.name = `q${index}-other`;
    other.placeholder = "Other (optional)";
    card.append(fieldset, other);
  });

  const foot = el("div", "ask-foot");
  const submit = el("button", "btn primary small", "Send answers");
  submit.type = "submit";
  foot.append(submit);
  card.append(foot);
  card.onsubmit = (submitEvent) => {
    submitEvent.preventDefault();
    sendJson({ type: "answer", id: event.id, answers: collectAnswers(card, event.questions) });
    submit.disabled = true;
    submit.textContent = "Answers sent";
    card.querySelectorAll("input").forEach((input) => (input.disabled = true));
  };

  currentTurn().append(card);
  scrollTrace();
}

// ----- Read the selected labels (or the free text) for every question -----
function collectAnswers(card, questions) {
  const answers = {};

  questions.forEach((question, index) => {
    const other = card.elements[`q${index}-other`].value.trim();
    const picked = [...card.querySelectorAll(`input[name="q${index}"]:checked`)].map((input) => input.value);
    answers[question.question] = other || (question.multiSelect ? picked : picked[0] || "");
  });
  return answers;
}

// ----- Append a table row made of text cells -----
function addRow(table, values, cellTag = "td") {
  const row = table.insertRow();

  for (const value of values) {
    const cell = el(cellTag, "", String(value));
    row.append(cell);
  }
  return row;
}

// ----- Show one bottom panel tab -----
function showPanel(name) {
  document.querySelectorAll(".panel-tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.panel === name));
  for (const key of ["citations", "critique", "output"]) {
    $(`panel-${key}`).hidden = key !== name;
  }
  $("ide").classList.remove("no-panel");
  $("toggle-panel").setAttribute("aria-pressed", "true");
}

// ----- check_citation result: table in the panel, verdict in the trace, colours on the pills -----
function renderCitations(result) {
  const panel = $("panel-citations");
  const table = el("table");
  addRow(table, ["#", "Status", "Paper", "Pages", "Quote"], "th");

  result.citations.forEach((item, index) => {
    const [first, last] = item.pages;
    const row = addRow(table, [index + 1, "", item.slug, first === last ? `p.${first}` : `p.${first}-${last}`, item.quote]);
    row.cells[1].append(el("span", `status-pill ${item.status === "VERIFIED" ? "ok" : "ko"}`, item.status));
    row.cells[4].className = "quote";
    state.citationStatus.set(normalizeQuote(item.quote), item.status);
  });

  panel.replaceChildren(table);
  $("count-citations").textContent = result.citations.length;
  document.querySelectorAll(".tag.paper").forEach(applyPillStatus);
  showPanel("citations");

  closeGroup();
  const verified = result.citations.filter((item) => item.status === "VERIFIED").length;
  const verdict = el("div", "verdict");
  verdict.append(
    icon("check", 15),
    el("span", `badge ${result.result === "PASS" ? "pass" : "fail"}`, result.result),
    el("span", "", `check_citation: ${verified} of ${result.citations.length} citations verified${result.reasons.length ? ` \u00b7 ${result.reasons.join(", ")}` : ""}`),
  );
  currentTurn().append(verdict);
  closeAnswer();
}

// ----- Critique: table in the panel and a one-line summary in the trace -----
function renderCritique(items) {
  const panel = $("panel-critique");
  const table = el("table");
  addRow(table, ["Severity", "Claim", "Problem", "Evidence", "Fix"], "th");

  for (const item of items) {
    const row = addRow(table, ["", item.claim, item.problem, item.evidence_status || "", item.fix]);
    row.cells[0].append(el("span", `sev ${item.severity}`, item.downgraded ? `${item.severity} (downgraded)` : item.severity));
  }
  panel.replaceChildren(items.length ? table : el("p", "empty", "No findings."));
  $("count-critique").textContent = items.length;
  showPanel("critique");

  const counts = { BLOCK: 0, REVISE: 0, NOTE: 0 };
  items.forEach((item) => (counts[item.severity] += 1));
  closeGroup();
  const verdict = el("div", "verdict");
  verdict.append(icon("scale", 15), el("span", "", `Critique from Kimi K3: ${counts.BLOCK} BLOCK, ${counts.REVISE} REVISE, ${counts.NOTE} NOTE`));
  currentTurn().append(verdict);
  closeAnswer();
}

// ----- Final line: result, time and cost; the composer is free again -----
function renderDone(event) {
  closeThought();
  closeGroup();
  const verdict = el("div", "verdict");
  verdict.append(
    el("span", `badge ${event.result === "PASS" ? "pass" : "fail"}`, `RESULT: ${event.result}`),
    el("span", "", `Finished in ${event.seconds} s \u00b7 ${event.cost_usd} USD`),
  );
  currentTurn().append(verdict);
  logOutput(`done: ${event.result}, ${event.seconds} s, ${event.cost_usd} USD`);
  stopRunning();
}

// ----- Leave the running state -----
function stopRunning() {
  state.running = false;
  state.turn = null;
  closeAnswer();
  $("run").disabled = false;
  $("question").disabled = false;
  setStatus("Ready");
  keepWorkingLast();
}

// ----- Build a nested folder view from a flat list of paths -----
function renderTree(entries, total) {
  const root = {};

  for (const path of entries) {
    let node = root;
    const parts = path.split("/");
    parts.forEach((part, index) => {
      if (index === parts.length - 1) node[part] = null;
      else node = node[part] = node[part] || {};
    });
  }

  const container = $("tree");
  container.replaceChildren(buildTreeLevel(root, "", 0));
  if (!entries.length) container.append(el("div", "tree-empty", "No files yet."));
  if (total > entries.length) container.append(el("div", "tree-empty", `${total - entries.length} more files`));
}

// ----- File icon by extension -----
function fileIcon(name) {
  if (/\.(md|txt|rst)$/i.test(name)) return "doc";
  if (/\.(py|r|rmd|js|ts|tsx|sh|ipynb|json|ya?ml|toml|nf|smk|snakefile)$/i.test(name)) return "code";
  return "file";
}

// ----- Render one folder level of the tree, folders first -----
function buildTreeLevel(node, prefix, depth) {
  const fragment = document.createDocumentFragment();
  const names = Object.keys(node).sort((a, b) => (node[a] === null) - (node[b] === null) || a.localeCompare(b));

  for (const name of names) {
    const path = prefix ? `${prefix}/${name}` : name;
    const row = el("div", "tree-row");
    row.style.paddingLeft = `${8 + depth * 12}px`;
    row.setAttribute("role", "treeitem");

    if (node[name] === null) {
      row.append(el("span", "", "\u00a0\u00a0"), icon(fileIcon(name), 14), el("span", "name", name));
      row.title = path;
      fragment.append(row);
      continue;
    }

    const open = state.openDirs.has(path);
    row.classList.add("dir");
    row.classList.toggle("open", open);
    const chev = icon("chevron", 12);
    chev.classList.add("chev");
    row.append(chev, icon("folder", 14), el("span", "name", name));
    row.setAttribute("aria-expanded", String(open));
    const children = el("div");
    children.hidden = !open;
    children.append(buildTreeLevel(node[name], path, depth + 1));
    row.onclick = () => {
      const nowOpen = !state.openDirs.has(path);
      nowOpen ? state.openDirs.add(path) : state.openDirs.delete(path);
      row.classList.toggle("open", nowOpen);
      row.setAttribute("aria-expanded", String(nowOpen));
      children.hidden = !nowOpen;
    };
    fragment.append(row, children);
  }
  return fragment;
}

// ----- Paper conversion progress in the sidebar -----
function renderPaper(event) {
  let row = document.querySelector(`.paper-row[data-name="${CSS.escape(event.name)}"]`);
  if (!row) {
    row = el("div", "paper-row");
    row.dataset.name = event.name;
    row.append(el("span", "dot"), el("span", "label"));
    $("paper-list").append(row);
  }

  row.className = `paper-row ${event.state}`;
  const detail = event.pages ? ` \u00b7 ${event.pages} p.` : event.error ? ` \u00b7 ${event.error}` : ` \u00b7 ${event.state}`;
  row.querySelector(".label").textContent = `${event.name}${detail}`;
  row.title = event.flags?.length ? `Injection flags: ${event.flags.join("; ")}` : event.state;
  if (event.flags?.length) logOutput(`${event.name}: injection flags ${event.flags.join("; ")}`);
}

// ----- Mark a welcome step done and update the composer chips -----
function markStep(step, chip, text) {
  $(step)?.classList.add("done");
  const node = $(chip);
  node.textContent = text;
  node.classList.add("set");
}

// ----- Turn .gitignore lines into path tests (common patterns: *, **, dir/, /anchored) -----
function parseGitignore(text) {
  const rules = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    let pattern = negate ? line.slice(1) : line;
    const dirOnly = pattern.endsWith("/");
    pattern = pattern.replace(/\/$/, "");
    const anchored = pattern.startsWith("/") || pattern.includes("/");
    pattern = pattern.replace(/^\//, "");
    const body = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\//g, "(.*/)?")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]");
    rules.push({ regex: new RegExp((anchored ? "^" : "(^|/)") + body + (dirOnly ? "/" : "(/|$)")), negate });
  }
  return rules;
}

// ----- True when a path is ignored by the parsed .gitignore rules -----
function isIgnored(path, rules) {
  let ignored = false;

  for (const rule of rules) {
    if (rule.regex.test(path)) ignored = !rule.negate;
  }
  return ignored;
}

// ----- Walk a folder handle from showDirectoryPicker into a flat list of files -----
async function walkDirectory(handle, prefix = "") {
  const files = [];

  for await (const entry of handle.values()) {
    const path = prefix + entry.name;
    if (EXCLUDED_PATH.test(path)) continue;
    if (entry.kind === "directory") files.push(...(await walkDirectory(entry, `${path}/`)));
    else files.push({ path, file: await entry.getFile() });
  }
  return files;
}

// ----- Files picked with the webkitdirectory fallback, top folder name removed -----
function filesFromInput(fileList) {
  return [...fileList].map((file) => ({ path: file.webkitRelativePath.split("/").slice(1).join("/"), file }));
}

// ----- Apply exclusions, .gitignore, size and type limits; say why the rest is not sent -----
async function filterProject(files) {
  const gitignore = files.find((item) => item.path === ".gitignore");
  const rules = gitignore ? parseGitignore(await gitignore.file.text()) : [];
  const keep = [];
  const skipped = { excluded: 0, gitignore: 0, binary: 0, large: 0, limit: 0 };
  let total = 0;

  for (const item of files) {
    if (EXCLUDED_PATH.test(item.path)) skipped.excluded += 1;
    else if (isIgnored(item.path, rules)) skipped.gitignore += 1;
    else if (BINARY_SUFFIX.test(item.path)) skipped.binary += 1;
    else if (item.file.size > MAX_FILE_BYTES) skipped.large += 1;
    else if (keep.length >= MAX_PROJECT_FILES || total + item.file.size > MAX_PROJECT_BYTES) skipped.limit += 1;
    else {
      keep.push(item);
      total += item.file.size;
    }
  }
  return { keep, skipped, total };
}

// ----- Show what will be uploaded and ask for confirmation -----
async function confirmProject(files, name) {
  const { keep, skipped, total } = await filterProject(files);
  const summary = $("upload-summary");
  const head = el(
    "p",
    "",
    `${keep.length} files, ${(total / 1e6).toFixed(1)} MB will be sent. Not sent: ${skipped.excluded} secrets or tool folders (.git, node_modules, .env), ${skipped.gitignore} in .gitignore, ${skipped.binary} binary, ${skipped.large} over 2 MB, ${skipped.limit} over the 50 MB or 3000 files limit.`,
  );
  const list = el("ul");
  keep.slice(0, 300).forEach((item) => list.append(el("li", "", item.path)));
  summary.replaceChildren(head, list);

  const dialog = $("upload-dialog");
  dialog.returnValue = "";
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
  if (dialog.returnValue === "send") await uploadProject(keep, name);
}

// ----- Send every kept file on the socket: one JSON header, then its bytes -----
async function uploadProject(files, name) {
  sendJson({ type: "codebase", mode: "upload" });
  logOutput(`Uploading ${files.length} files`);

  for (const item of files) {
    const data = await item.file.arrayBuffer();
    if (new Uint8Array(data.slice(0, 8192)).includes(0)) continue;
    sendJson({ type: "file", path: item.path });
    state.socket.send(data);
  }
  sendJson({ type: "codebase_done" });
  state.codebase = name;
  $("ide-project").textContent = name;
  markStep("step-codebase", "chip-codebase", `codebase: ${name}`);
}

// ----- "Open folder...": native picker where available, folder input otherwise -----
async function openFolder() {
  if (!window.showDirectoryPicker) {
    $("folder-input").click();
    return;
  }

  try {
    const handle = await window.showDirectoryPicker();
    await confirmProject(await walkDirectory(handle), handle.name);
  } catch (error) {
    if (error.name !== "AbortError") addError(String(error));
  }
}

// ----- Clone a public GitHub repository into the session -----
function cloneRepo(url) {
  const clean = url.trim();
  if (!clean) return;

  sendJson({ type: "codebase", mode: "github", url: clean });
  state.codebase = clean.replace(/^https:\/\/github\.com\//, "").replace(/\.git$|\/$/g, "");
  $("ide-project").textContent = state.codebase;
  markStep("step-codebase", "chip-codebase", `codebase: ${state.codebase}`);
}

// ----- Use the demo corpus from the cache -----
function useDemoPapers() {
  sendJson({ type: "papers", mode: "demo" });
  state.papers = "21 demo papers";
  state.openDirs.add(".research/ingested-papers");
  markStep("step-papers", "chip-papers", "papers: 21 demo");
  logOutput("Using the 21 demo papers from the cache");
}

// ----- SHA-256 of a file in the browser (WebCrypto) -----
async function sha256(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ----- Rough page count of a PDF, for the time estimate only -----
function estimatePages(buffer) {
  const matches = new TextDecoder("latin1").decode(buffer).match(/\/Type\s*\/Page[^s]/g);
  return matches ? matches.length : 12;
}

// ----- Hash the chosen PDFs and ask the server which ones are already cached -----
async function choosePdfs(fileList) {
  const pdfs = [...fileList].filter((file) => file.name.toLowerCase().endsWith(".pdf"));
  if (pdfs.length > MAX_PDFS) addError(`Only the first ${MAX_PDFS} PDFs are used.`);
  state.pendingPdfs = [];

  for (const file of pdfs.slice(0, MAX_PDFS)) {
    if (file.size > MAX_PDF_BYTES) {
      renderPaper({ name: file.name, state: "rejected", error: "over 20 MB" });
      continue;
    }
    const buffer = await file.arrayBuffer();
    state.pendingPdfs.push({ name: file.name, buffer, sha256: await sha256(buffer), pages: estimatePages(buffer) });
  }
  if (!state.pendingPdfs.length) return;
  sendJson({ type: "papers", mode: "upload", files: state.pendingPdfs.map(({ name, sha256, pages }) => ({ name, sha256, pages })) });
}

// ----- The popup before converting: cached files are instant, the rest takes minutes -----
async function showConvertDialog(event) {
  $("convert-text").textContent = `Converting PDFs to Markdown is slow (about ${event.minutes} min for ${event.missing.length} files). ${event.cached.length} of your files are already in the cache and are instant.`;
  const dialog = $("convert-dialog");
  dialog.returnValue = "";
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));

  for (const pdf of state.pendingPdfs) {
    sendJson({ type: "paper_upload", name: pdf.name });
    state.socket.send(pdf.buffer);
  }
  sendJson({ type: "papers_go", rerun: dialog.returnValue === "rerun" });
  state.papers = `${state.pendingPdfs.length} PDFs`;
  markStep("step-papers", "chip-papers", `papers: ${state.pendingPdfs.length} PDFs`);
  state.pendingPdfs = [];
}

// ----- Start a run: user bubble, working indicator, question to the server -----
function run(question) {
  const text = question.trim();
  if (!text || state.running) return;
  if (!state.papers) {
    addError("Choose the demo papers or upload PDFs first.");
    return;
  }

  if (!state.codebase) {
    sendJson({ type: "codebase", mode: "none" });
    markStep("step-codebase", "chip-codebase", "codebase: none");
    state.codebase = "none";
  }
  state.turn = null;
  currentTurn().append(el("div", "user-msg", text));
  state.running = true;
  $("run").disabled = true;
  $("question").value = "";
  setStatus("Running");
  sendJson({ type: "run", question: text });
  keepWorkingLast();
}

// ----- One small bar chart per metric: conditions on the axis, one series, hover tooltip -----
function drawChart(metric, conditions, values) {
  const width = 320;
  const height = 200;
  const pad = { top: 24, right: 8, bottom: 28, left: 8 };
  const data = conditions.map((condition) => ({ condition, value: values[condition.id]?.[metric.id] }));
  const max = Math.max(...data.map((item) => item.value ?? 0), metric.unit === "%" ? 1 : 0) || 1;
  const band = (width - pad.left - pad.right) / data.length;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", metric.label);

  const axis = document.createElementNS(SVG_NS, "line");
  axis.setAttribute("class", "axis");
  axis.setAttribute("x1", pad.left);
  axis.setAttribute("x2", width - pad.right);
  axis.setAttribute("y1", height - pad.bottom);
  axis.setAttribute("y2", height - pad.bottom);
  svg.append(axis);

  data.forEach((item, index) => {
    const x = pad.left + index * band + band * 0.2;
    const barWidth = band * 0.6;
    const barHeight = item.value == null ? 0 : ((height - pad.top - pad.bottom) * item.value) / max;
    const y = height - pad.bottom - barHeight;
    const radius = Math.min(4, barHeight, barWidth / 2);
    const bar = document.createElementNS(SVG_NS, "path");
    bar.setAttribute("d", `M${x},${y + barHeight} V${y + radius} Q${x},${y} ${x + radius},${y} H${x + barWidth - radius} Q${x + barWidth},${y} ${x + barWidth},${y + radius} V${y + barHeight} Z`);
    bar.setAttribute("class", "bar");
    bar.setAttribute("tabindex", "0");
    const shown = formatValue(item.value, metric.unit);
    const label = `${item.condition.id}: ${item.condition.label}`;
    bar.addEventListener("pointermove", (event) => showTooltip(event, shown, label));
    bar.addEventListener("focus", (event) => showTooltip(event, shown, label));
    bar.addEventListener("pointerleave", hideTooltip);
    bar.addEventListener("blur", hideTooltip);

    const value = document.createElementNS(SVG_NS, "text");
    value.setAttribute("class", "value");
    value.setAttribute("x", x + barWidth / 2);
    value.setAttribute("y", y - 6);
    value.setAttribute("text-anchor", "middle");
    value.textContent = shown;
    const name = document.createElementNS(SVG_NS, "text");
    name.setAttribute("x", x + barWidth / 2);
    name.setAttribute("y", height - 10);
    name.setAttribute("text-anchor", "middle");
    name.textContent = item.condition.id;
    svg.append(bar, value, name);
  });

  const figure = el("div", "chart");
  figure.append(el("h3", "", metric.label), svg);
  return figure;
}

// ----- Format a metric value for labels, tooltip and table -----
function formatValue(value, unit) {
  if (value == null) return "n/a";
  if (unit === "%") return `${Math.round(value * 100)}%`;
  if (unit === "USD") return `$${value.toFixed(2)}`;
  if (unit === "s") return `${Math.round(value)} s`;
  return value.toFixed(2);
}

// ----- Tooltip: value first, label second -----
function showTooltip(event, value, label) {
  const tooltip = $("tooltip");
  tooltip.replaceChildren(el("strong", "", value), document.createTextNode(label));
  const box = event.target.getBoundingClientRect();
  tooltip.style.left = `${Math.min((event.clientX || box.left) + 12, window.innerWidth - 440)}px`;
  tooltip.style.top = `${(event.clientY || box.top) + 14}px`;
  tooltip.hidden = false;
}

// ----- Hide the tooltip -----
function hideTooltip() {
  $("tooltip").hidden = true;
}

// ----- Benchmark section: small multiples plus the same numbers as a table -----
async function loadResults() {
  const results = await (await fetch("/api/results")).json();
  const charts = $("charts");
  if (!results.metrics || !results.conditions?.length) {
    charts.textContent = "Results appear here after the eval run.";
    return;
  }

  charts.replaceChildren(...results.metrics.map((metric) => drawChart(metric, results.conditions, results.values)));
  const table = $("results-table");
  addRow(table, ["Condition", ...results.metrics.map((metric) => metric.label)], "th");
  for (const condition of results.conditions) {
    addRow(table, [`${condition.id}: ${condition.label}`, ...results.metrics.map((metric) => formatValue(results.values[condition.id]?.[metric.id], metric.unit))]);
  }
}

// ----- Make the welcome card a drop zone for PDFs -----
function bindDropZone(zone) {
  zone.ondragover = (event) => {
    event.preventDefault();
    zone.classList.add("drop");
  };
  zone.ondragleave = () => zone.classList.remove("drop");
  zone.ondrop = (event) => {
    event.preventDefault();
    zone.classList.remove("drop");
    choosePdfs(event.dataTransfer.files);
  };
}

// ----- Wire buttons, inputs, toggles and keyboard -----
function bindControls() {
  $("open-folder").onclick = openFolder;
  $("open-folder-main").onclick = openFolder;
  $("folder-input").onchange = (event) => {
    const files = filesFromInput(event.target.files);
    const name = event.target.files[0]?.webkitRelativePath.split("/")[0] || "folder";
    confirmProject(files, name);
  };
  $("clone-github").onclick = () => cloneRepo($("github-url").value);
  $("show-clone").onclick = async () => {
    const dialog = $("clone-dialog");
    dialog.returnValue = "";
    dialog.showModal();
    await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
    if (dialog.returnValue === "clone") cloneRepo($("github-url-dialog").value);
  };
  $("no-codebase").onclick = () => {
    sendJson({ type: "codebase", mode: "none" });
    state.codebase = "none";
    markStep("step-codebase", "chip-codebase", "codebase: none");
  };

  $("demo-papers").onclick = useDemoPapers;
  $("demo-papers-side").onclick = useDemoPapers;
  $("open-pdfs").onclick = () => $("pdf-input").click();
  $("open-pdfs-side").onclick = () => $("pdf-input").click();
  $("pdf-input").onchange = (event) => choosePdfs(event.target.files);
  bindDropZone($("step-papers"));

  document.querySelectorAll(".suggestion").forEach((button) => {
    button.onclick = () => {
      $("question").value = button.textContent;
      $("question").focus();
    };
  });
  $("composer").onsubmit = (event) => {
    event.preventDefault();
    run($("question").value);
  };
  $("question").onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      run($("question").value);
    }
  };

  $("toggle-side").onclick = () => {
    const hidden = $("ide").classList.toggle("no-side");
    $("toggle-side").setAttribute("aria-pressed", String(!hidden));
  };
  $("toggle-panel").onclick = () => {
    const hidden = $("ide").classList.toggle("no-panel");
    $("toggle-panel").setAttribute("aria-pressed", String(!hidden));
  };
  document.querySelectorAll(".panel-tab").forEach((tab) => (tab.onclick = () => showPanel(tab.dataset.panel)));
}

// ----- Pill navigation: a cursor slides under the hovered or focused link -----
function bindNavPill() {
  const pill = $("nav-pill");
  const cursor = pill.querySelector(".nav-cursor");

  const moveTo = (link) => {
    const item = link.parentElement;
    cursor.style.left = `${item.offsetLeft}px`;
    cursor.style.width = `${item.offsetWidth}px`;
    cursor.style.opacity = "1";
  };
  pill.querySelectorAll("a:not(.star-btn)").forEach((link) => {
    link.addEventListener("mouseenter", () => moveTo(link));
    link.addEventListener("focus", () => moveTo(link));
  });
  pill.querySelector(".star-btn").addEventListener("mouseenter", () => (cursor.style.opacity = "0"));
  pill.addEventListener("mouseleave", () => (cursor.style.opacity = "0"));
  pill.addEventListener("focusout", (event) => {
    if (!pill.contains(event.relatedTarget)) cursor.style.opacity = "0";
  });
}

// ----- Floating pill: hides while scrolling down, comes back when scrolling up or near the top -----
function bindFloatingNav() {
  const nav = $("topnav");
  let lastY = window.scrollY;
  let queued = false;

  window.addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const y = window.scrollY;
      if (y < 80 || y < lastY - 4) nav.classList.remove("away");
      else if (y > lastY + 4) nav.classList.add("away");
      lastY = y;
    });
  }, { passive: true });
}

// ----- Snap stage: crossing about an inch into the IDE zone snaps the page to it and makes it full screen -----
function bindScrollStage() {
  const stage = $("ide-stage");
  const INCH = 96;
  const enabled = () => window.innerWidth > 860;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let lastY = window.scrollY;
  let settling = false;
  let queued = false;

  const setFull = (on) => {
    stage.classList.toggle("full", on);
    document.body.classList.toggle("ide-full", on);
    $("toggle-full").setAttribute("aria-pressed", String(on));
  };

  const holdScroll = (event) => {
    if (settling) event.preventDefault();
  };

  const snapIn = () => {
    settling = true;
    setFull(true);
    const target = () => stage.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: target(), behavior: reduced ? "auto" : "smooth" });
    setTimeout(() => {
      if (Math.abs(stage.getBoundingClientRect().top) > 1) window.scrollTo({ top: target(), behavior: "auto" });
      settling = false;
      lastY = window.scrollY;
    }, reduced ? 50 : 650);
  };

  const check = () => {
    queued = false;
    if (!enabled() || settling) {
      lastY = window.scrollY;
      return;
    }
    const box = stage.getBoundingClientRect();
    const down = window.scrollY > lastY;
    const up = window.scrollY < lastY;
    lastY = window.scrollY;
    const full = stage.classList.contains("full");

    if (!full && down && box.top < window.innerHeight - INCH && box.top > 0) snapIn();
    else if (!full && up && box.bottom > INCH && box.top < 0) snapIn();
    else if (full && (box.top > INCH || box.bottom < window.innerHeight - INCH)) setFull(false);
  };

  window.addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(check);
  }, { passive: true });

  window.addEventListener("wheel", holdScroll, { passive: false });
  window.addEventListener("touchmove", holdScroll, { passive: false });
  $("toggle-full").onclick = () => (stage.classList.contains("full") ? setFull(false) : snapIn());
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && stage.classList.contains("full") && !document.querySelector("dialog[open]")) setFull(false);
  });
  document.querySelectorAll('a[data-full="true"]').forEach((link) => {
    link.addEventListener("click", (event) => {
      if (!enabled()) return;
      event.preventDefault();
      snapIn();
      history.replaceState(null, "", "#try");
    });
  });
}

// ----- Hex colour to "r,g,b" for rgba() strings -----
function hexToRgb(hex) {
  const value = parseInt(hex.trim().replace("#", ""), 16);
  return `${(value >> 16) & 255},${(value >> 8) & 255},${value & 255}`;
}

// ----- Wave mesh hero: a field of dots rolling to the horizon, a hill under the pointer, rings on click -----
function startWaveMesh(host, canvas) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const CAM = 0.62;
  const NEAR = 0.35;
  const FAR = 3.4;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = !matchMedia("(hover: hover) and (pointer: fine)").matches;
  const dpr = Math.min(devicePixelRatio, 2);
  const pointer = { x: 0, z: 1.4, s: 0, tx: 0, tz: 1.4, ts: 0 };
  const rings = [];
  const start = performance.now();
  let width = 0;
  let height = 0;
  let cols = 0;
  let rows = 0;
  let focal = 0;
  let horizon = 0;
  let raf = 0;
  let visible = true;
  let last = 0;
  let dot = "";
  let accent = "";

  const readColors = () => {
    const style = getComputedStyle(document.documentElement);
    dot = hexToRgb(style.getPropertyValue("--wave-dot") || "#c9d6ea");
    accent = hexToRgb(style.getPropertyValue("--wave-accent") || "#f0b37a");
  };

  const resize = () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w === width && h === height) return;
    width = w;
    height = h;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    focal = Math.max(width, height * 1.2) * 0.55;
    horizon = Math.max(height * 0.18, height * 0.42 - 190);
    cols = Math.round(Math.min(150, Math.max(56, width / 9)));
    rows = Math.round(Math.min(90, Math.max(48, height / 9.5)));
  };

  const halfWidth = () => (width / 2 / focal) * FAR * 1.05;

  const surface = (x, z, t) => {
    let y = 0.085 * Math.sin(x * 2.2 + t * 0.7) + 0.07 * Math.sin(z * 2.9 - t * 0.9 + x * 0.8) + 0.03 * Math.sin((x + z) * 6.1 + t * 1.6);
    if (pointer.s > 0.01) {
      const d2 = (x - pointer.x) ** 2 + (z - pointer.z) ** 2;
      y += 0.24 * pointer.s * Math.exp(-d2 / 0.07);
    }
    for (const ring of rings) {
      const age = t - ring.t;
      const distance = Math.hypot(x - ring.x, z - ring.z);
      y += 0.2 * Math.exp(-((distance - age * 1.15) ** 2) / 0.014) * Math.exp(-age * 0.75);
    }
    return y;
  };

  const frame = (t) => {
    ctx.clearRect(0, 0, width, height);
    pointer.x += (pointer.tx - pointer.x) * 0.1;
    pointer.z += (pointer.tz - pointer.z) * 0.1;
    pointer.s += (pointer.ts - pointer.s) * 0.06;
    while (rings.length && t - rings[0].t > 5) rings.shift();

    const half = halfWidth();
    const hot = [];
    for (let j = 0; j < rows; j++) {
      const z = FAR * Math.pow(NEAR / FAR, j / (rows - 1));
      const fog = Math.pow(1 - (z - NEAR) / (FAR - NEAR), 1.25);
      const size = Math.max(0.8, Math.min(3.2, 2.3 / z));
      ctx.fillStyle = `rgba(${dot},${(0.12 + fog * 0.85).toFixed(3)})`;
      for (let i = 0; i < cols; i++) {
        const x = -half + (i / (cols - 1)) * half * 2;
        const y = surface(x, z, t);
        const sx = width / 2 + (x / z) * focal;
        if (sx < -4 || sx > width + 4) continue;
        const sy = horizon + ((CAM - y) / z) * focal;
        if (y > 0.16) {
          hot.push(sx, sy, size, fog);
          continue;
        }
        ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
      }
    }

    for (let k = 0; k < hot.length; k += 4) {
      ctx.fillStyle = `rgba(${accent},${(0.2 + hot[k + 3] * 0.8).toFixed(3)})`;
      const s = hot[k + 2] * 1.15;
      ctx.fillRect(hot[k] - s / 2, hot[k + 1] - s / 2, s, s);
    }
  };

  const now = () => (performance.now() - start) / 1000;
  const loop = (ms) => {
    if (!visible || document.hidden) {
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(loop);
    if (coarse && ms - last < 30) return;
    last = ms;
    resize();
    frame(now());
  };
  const wake = () => {
    if (!reduced && !raf && visible && !document.hidden) raf = requestAnimationFrame(loop);
  };

  const ground = (event) => {
    const box = host.getBoundingClientRect();
    const sx = event.clientX - box.left;
    const sy = event.clientY - box.top;
    if (sx < 0 || sy < 0 || sx > box.width || sy > box.height || sy <= horizon + 4) return null;
    const z = Math.min(FAR, Math.max(NEAR, (CAM * focal) / (sy - horizon)));
    return { x: ((sx - width / 2) * z) / focal, z };
  };

  readColors();
  resize();
  frame(reduced ? 3 : 0);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    wake();
  }).observe(host);
  new ResizeObserver(() => {
    resize();
    if (reduced) frame(3);
  }).observe(host);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    readColors();
    if (reduced) frame(3);
  });
  document.addEventListener("visibilitychange", wake);
  if (reduced) return;

  wake();
  if (!coarse) {
    window.addEventListener(
      "pointermove",
      (event) => {
        const point = ground(event);
        if (point) {
          pointer.tx = point.x;
          pointer.tz = point.z;
          if (pointer.s < 0.05) {
            pointer.x = point.x;
            pointer.z = point.z;
          }
        }
        pointer.ts = point ? 1 : 0;
      },
      { passive: true },
    );
  }
  window.addEventListener(
    "pointerdown",
    (event) => {
      const point = ground(event);
      if (point) rings.push({ x: point.x, z: point.z, t: now() });
    },
    { passive: true },
  );
}

// ----- Install snippet: tabs per agent (mouse and arrow keys) and one copy button for the active tab -----
function bindSnippet() {
  const tabs = [...document.querySelectorAll(".snippet-tab")];
  const copy = $("snippet-copy");

  const select = (tab) => {
    tabs.forEach((other) => {
      const active = other === tab;
      other.setAttribute("aria-selected", String(active));
      other.tabIndex = active ? 0 : -1;
      $(other.getAttribute("aria-controls")).hidden = !active;
    });
  };
  tabs.forEach((tab, index) => {
    tab.onclick = () => select(tab);
    tab.onkeydown = (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      const next = tabs[(index + step + tabs.length) % tabs.length];
      select(next);
      next.focus();
    };
  });

  copy.onclick = async () => {
    const active = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
    const code = $(active.getAttribute("aria-controls")).querySelector("pre").textContent.trim();
    try {
      await navigator.clipboard.writeText(code);
      copy.classList.add("done");
      setTimeout(() => copy.classList.remove("done"), 2000);
    } catch {
      copy.title = "Copy failed";
    }
  };
}

// ----- Star count on the GitHub buttons, from the public GitHub API; hidden if it fails -----
async function loadStars() {
  const slots = document.querySelectorAll("[data-stars]");
  try {
    const response = await fetch("https://api.github.com/repos/lucabarattini/a-better-goal-mode");
    if (!response.ok) throw new Error(String(response.status));
    const count = (await response.json()).stargazers_count;
    const text = count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count);
    slots.forEach((slot) => (slot.textContent = text));
  } catch {
    slots.forEach((slot) => slot.parentElement.remove());
  }
}

bindControls();
startWaveMesh($("top"), $("hero-canvas"));
loadStars();
bindSnippet();
bindNavPill();
bindFloatingNav();
bindScrollStage();
connect();
loadResults();
