const EXCLUDED_PATH = /(^|\/)(\.git|node_modules|\.venv|venv|__pycache__|\.research|\.claude|\.agents)(\/|$)|(^|\/)\.env[^/]*$|\.(pem|key|p12|pfx)$|(^|\/)id_[^/]*$|(^|\/)credentials[^/]*$/i;
const BINARY_SUFFIX = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|bz2|xz|7z|tar|bam|sam|cram|fastq|fq|fasta|fa|h5|hdf5|rds|rdata|pkl|pickle|npy|npz|parquet|feather|so|dylib|dll|exe|bin|whl|jar|class|o|a|mp4|mov|mp3|wav|woff2?|ttf|otf|sqlite|db)$/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PROJECT_BYTES = 50 * 1024 * 1024;
const MAX_PROJECT_FILES = 3000;
const MAX_PDFS = 25;
const MAX_PDF_BYTES = 20 * 1024 * 1024;

const state = {
  socket: null,
  pendingProject: [],
  pendingPdfs: [],
  answerBlock: null,
  toolLines: new Map(),
  papersChosen: false,
};

const $ = (id) => document.getElementById(id);

// ----- Open the WebSocket session, passing the evaluator token from the page URL if present -----
function connect() {
  const token = new URLSearchParams(location.search).get("token") || "";
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${location.host}/ws?token=${encodeURIComponent(token)}`);
  socket.binaryType = "arraybuffer";

  socket.onopen = () => setState("Connected");
  socket.onclose = () => setState("Disconnected. Reload the page to start a new session.");
  socket.onmessage = (event) => handleEvent(JSON.parse(event.data));
  state.socket = socket;
}

// ----- Send one JSON message on the session socket -----
function sendJson(message) {
  state.socket.send(JSON.stringify(message));
}

// ----- Show the session state next to the Run button -----
function setState(text) {
  $("session-state").textContent = text;
}

// ----- Route one server event to its renderer -----
function handleEvent(event) {
  if (event.type === "ready") setState(event.privileged ? "Connected (evaluator token)" : "Connected");
  else if (event.type === "tree") renderTree(event.entries, event.total);
  else if (event.type === "status") addLine("status", event.text);
  else if (event.type === "error") addLine("error", event.text);
  else if (event.type === "text") appendText(event.delta);
  else if (event.type === "tool") addTool(event);
  else if (event.type === "tool_result") addToolResult(event);
  else if (event.type === "question") renderQuestions(event);
  else if (event.type === "papers_status") showConvertDialog(event);
  else if (event.type === "paper") renderPaper(event);
  else if (event.type === "citations") renderCitations(event.result);
  else if (event.type === "critique") renderCritique(event.items);
  else if (event.type === "done") renderDone(event);
}

// ----- Append a plain line (status or error) to the agent flow -----
function addLine(kind, text) {
  const line = document.createElement("div");
  line.className = kind;
  line.textContent = text;
  $("flow").append(line);
  state.answerBlock = null;
  scrollFlow();
}

// ----- Keep the flow scrolled to the newest line -----
function scrollFlow() {
  const flow = $("flow");
  flow.scrollTop = flow.scrollHeight;
}

// ----- Stream assistant text into the current text block, with tags highlighted -----
function appendText(delta) {
  if (!state.answerBlock) {
    state.answerBlock = document.createElement("div");
    state.answerBlock.className = "text";
    state.answerBlock.dataset.raw = "";
    $("flow").append(state.answerBlock);
  }
  state.answerBlock.dataset.raw += delta;
  renderTaggedText(state.answerBlock, state.answerBlock.dataset.raw);
  scrollFlow();
}

// ----- Render text with [PAPER], [REASONING] and [HYPOTHESIS] tags colored, using text nodes only -----
function renderTaggedText(element, raw) {
  element.replaceChildren();
  const pattern = /\[(PAPER [^\]]*|REASONING|HYPOTHESIS)\]/g;
  let last = 0;

  for (const match of raw.matchAll(pattern)) {
    element.append(document.createTextNode(raw.slice(last, match.index)));
    const tag = document.createElement("span");
    tag.className = "tag-" + match[1].split(" ")[0].toLowerCase();
    tag.textContent = match[0];
    element.append(tag);
    last = match.index + match[0].length;
  }
  element.append(document.createTextNode(raw.slice(last)));
}

// ----- One compact line per tool call, Claude Code style -----
function addTool(event) {
  const line = document.createElement("div");
  line.className = "tool" + (event.sub ? " sub" : "");
  line.textContent = event.summary;
  $("flow").append(line);
  state.toolLines.set(event.id, line);
  state.answerBlock = null;
  scrollFlow();
}

// ----- Add the result summary (line count or error) to its tool line -----
function addToolResult(event) {
  const line = state.toolLines.get(event.id);
  if (!line) return;
  const result = document.createElement("span");
  result.className = "result";
  result.textContent = `(${event.summary})`;
  line.append(result);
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
  container.replaceChildren(buildTreeNode(root, 0));
  if (total > entries.length) {
    const more = document.createElement("div");
    more.className = "file";
    more.textContent = `... ${total - entries.length} more files`;
    container.append(more);
  }
}

// ----- Render one folder level of the tree -----
function buildTreeNode(node, depth) {
  const fragment = document.createDocumentFragment();
  const names = Object.keys(node).sort((a, b) => (node[a] === null) - (node[b] === null) || a.localeCompare(b));

  for (const name of names) {
    if (node[name] === null) {
      const file = document.createElement("div");
      file.className = "file";
      file.textContent = name;
      file.title = name;
      fragment.append(file);
      continue;
    }
    const folder = document.createElement("details");
    folder.open = depth === 0;
    const summary = document.createElement("summary");
    summary.textContent = name;
    folder.append(summary, buildTreeNode(node[name], depth + 1));
    fragment.append(folder);
  }
  return fragment;
}

// ----- Question cards: the recommended (first) option is preselected with its reason -----
function renderQuestions(event) {
  const card = document.createElement("form");
  card.className = "question-card";

  event.questions.forEach((question, index) => {
    const fieldset = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = `${question.header ? question.header + ": " : ""}${question.question}`;
    fieldset.append(legend);

    question.options.forEach((option, optionIndex) => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = question.multiSelect ? "checkbox" : "radio";
      input.name = `q${index}`;
      input.value = option.label;
      input.checked = optionIndex === 0;
      const why = document.createElement("span");
      why.className = "why";
      why.textContent = option.description || "";
      label.append(input, " " + option.label, why);
      fieldset.append(label);
    });

    const other = document.createElement("input");
    other.type = "text";
    other.name = `q${index}-other`;
    other.placeholder = "Other (optional)";
    fieldset.append(other);
    card.append(fieldset);
  });

  const submit = document.createElement("button");
  submit.className = "primary";
  submit.textContent = "Send answers";
  card.append(submit);
  card.onsubmit = (submitEvent) => {
    submitEvent.preventDefault();
    sendJson({ type: "answer", id: event.id, answers: collectAnswers(card, event.questions) });
    submit.disabled = true;
    submit.textContent = "Answers sent";
  };

  $("flow").append(card);
  state.answerBlock = null;
  scrollFlow();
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

// ----- Citation table from check_citation, ending with PASS or FAIL -----
function renderCitations(result) {
  const block = document.createElement("div");
  block.className = "report";
  const title = document.createElement("h3");
  title.textContent = "check_citation ";
  const badge = document.createElement("span");
  badge.className = "badge " + (result.result === "PASS" ? "pass" : "fail");
  badge.textContent = result.result;
  title.append(badge);

  const table = document.createElement("table");
  addRow(table, ["#", "Status", "Paper", "Pages", "Quote"], "th");
  result.citations.forEach((item, index) => {
    const [first, last] = item.pages;
    addRow(table, [index + 1, item.status, item.slug, first === last ? `p.${first}` : `p.${first}-${last}`, item.quote]);
  });

  block.append(title, table);
  if (result.reasons.length) {
    const reasons = document.createElement("p");
    reasons.textContent = "Reasons: " + result.reasons.join(", ");
    block.append(reasons);
  }
  $("flow").append(block);
  state.answerBlock = null;
  scrollFlow();
}

// ----- Critique findings, most severe first -----
function renderCritique(items) {
  const block = document.createElement("div");
  block.className = "report";
  const title = document.createElement("h3");
  title.textContent = "Critique (Kimi on Bedrock)";
  const table = document.createElement("table");
  addRow(table, ["Severity", "Claim", "Problem", "Evidence", "Fix"], "th");

  for (const item of items) {
    const row = addRow(table, [item.severity, item.claim, item.problem, item.evidence_status || "", item.fix]);
    row.cells[0].className = "sev-" + item.severity;
    if (item.downgraded) row.cells[0].textContent += " (downgraded)";
  }

  block.append(title, table);
  $("flow").append(block);
  state.answerBlock = null;
  scrollFlow();
}

// ----- Append a table row made of text cells -----
function addRow(table, values, cellTag = "td") {
  const row = table.insertRow();
  for (const value of values) {
    const cell = document.createElement(cellTag);
    cell.textContent = String(value);
    row.append(cell);
  }
  return row;
}

// ----- Final line: result, time and cost -----
function renderDone(event) {
  const line = document.createElement("div");
  line.className = "report";
  const badge = document.createElement("span");
  badge.className = "badge " + (event.result === "PASS" ? "pass" : "fail");
  badge.textContent = `RESULT: ${event.result}`;
  line.append(badge, ` ${event.seconds} s, ${event.cost_usd} USD`);
  $("flow").append(line);
  $("run").disabled = false;
  scrollFlow();
}

// ----- Paper conversion progress in the papers step -----
function renderPaper(event) {
  let row = document.querySelector(`.paper-list [data-name="${CSS.escape(event.name)}"]`);
  if (!row) {
    row = document.createElement("div");
    row.dataset.name = event.name;
    $("paper-list").append(row);
  }
  row.className = event.state;
  const detail = event.pages ? ` (${event.pages} pages)` : event.error ? ` (${event.error})` : "";
  const flags = event.flags && event.flags.length ? ` injection flags: ${event.flags.join("; ")}` : "";
  row.textContent = `${event.state.padEnd(10)} ${event.name}${detail}${flags}`;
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
    const prefix = anchored ? "^" : "(^|/)";
    const suffix = dirOnly ? "/" : "(/|$)";
    rules.push({ regex: new RegExp(prefix + body + suffix), negate });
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
    if (entry.kind === "directory") files.push(...(await walkDirectory(entry, path + "/")));
    else files.push({ path, file: await entry.getFile() });
  }
  return files;
}

// ----- Files picked with the webkitdirectory fallback, top folder name removed -----
function filesFromInput(fileList) {
  return [...fileList].map((file) => ({
    path: file.webkitRelativePath.split("/").slice(1).join("/"),
    file,
  }));
}

// ----- Apply exclusions, .gitignore, size and type limits; return what will be sent and why the rest is not -----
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
async function confirmProject(files) {
  const { keep, skipped, total } = await filterProject(files);
  const summary = $("upload-summary");
  summary.replaceChildren();

  const head = document.createElement("p");
  head.textContent = `${keep.length} files, ${(total / 1e6).toFixed(1)} MB will be sent. Not sent: ${skipped.excluded} secrets or tool folders (.git, node_modules, .env...), ${skipped.gitignore} in .gitignore, ${skipped.binary} binary, ${skipped.large} over 2 MB, ${skipped.limit} over the 50 MB / 3000 files limit.`;
  const list = document.createElement("ul");
  keep.slice(0, 300).forEach((item) => {
    const entry = document.createElement("li");
    entry.textContent = item.path;
    list.append(entry);
  });
  summary.append(head, list);

  const dialog = $("upload-dialog");
  dialog.returnValue = "";
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
  if (dialog.returnValue === "send") await uploadProject(keep);
}

// ----- Send every kept file on the socket: one JSON header then its bytes -----
async function uploadProject(files) {
  sendJson({ type: "codebase", mode: "upload" });
  addLine("status", `Uploading ${files.length} files`);

  for (const item of files) {
    const data = await item.file.arrayBuffer();
    if (new Uint8Array(data.slice(0, 8192)).includes(0)) continue;
    sendJson({ type: "file", path: item.path });
    state.socket.send(data);
  }
  sendJson({ type: "codebase_done" });
}

// ----- "Open folder...": native picker where available, folder input otherwise -----
async function openFolder() {
  if (window.showDirectoryPicker) {
    try {
      const handle = await window.showDirectoryPicker();
      await confirmProject(await walkDirectory(handle));
    } catch (error) {
      if (error.name !== "AbortError") addLine("error", String(error));
    }
    return;
  }
  $("folder-input").click();
}

// ----- SHA-256 of a file in the browser (WebCrypto) -----
async function sha256(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ----- Rough page count of a PDF, for the time estimate only -----
function estimatePages(buffer) {
  const text = new TextDecoder("latin1").decode(buffer);
  const matches = text.match(/\/Type\s*\/Page[^s]/g);
  return matches ? matches.length : 12;
}

// ----- Hash the chosen PDFs and ask the server which ones are already cached -----
async function choosePdfs(fileList) {
  const pdfs = [...fileList].filter((file) => file.name.toLowerCase().endsWith(".pdf"));
  if (pdfs.length > MAX_PDFS) addLine("error", `Only the first ${MAX_PDFS} PDFs are used.`);

  state.pendingPdfs = [];
  for (const file of pdfs.slice(0, MAX_PDFS)) {
    if (file.size > MAX_PDF_BYTES) {
      renderPaper({ name: file.name, state: "rejected", error: "over 20 MB" });
      continue;
    }
    const buffer = await file.arrayBuffer();
    state.pendingPdfs.push({ name: file.name, buffer, sha256: await sha256(buffer), pages: estimatePages(buffer) });
  }
  sendJson({
    type: "papers",
    mode: "upload",
    files: state.pendingPdfs.map(({ name, sha256, pages }) => ({ name, sha256, pages })),
  });
}

// ----- The popup before converting: cached files are instant, the rest takes minutes -----
async function showConvertDialog(event) {
  $("convert-text").textContent =
    `Converting PDFs to Markdown is slow (about ${event.minutes} min for ${event.missing.length} files). ` +
    `${event.cached.length} of your files are already in the cache and are instant.`;
  const dialog = $("convert-dialog");
  dialog.returnValue = "";
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));

  const rerun = dialog.returnValue === "rerun";
  for (const pdf of state.pendingPdfs) {
    sendJson({ type: "paper_upload", name: pdf.name });
    state.socket.send(pdf.buffer);
  }
  sendJson({ type: "papers_go", rerun });
  state.pendingPdfs = [];
  state.papersChosen = true;
}

// ----- One small bar chart per metric: conditions on the axis, one series, hover tooltip -----
function drawChart(metric, conditions, values) {
  const width = 320;
  const height = 200;
  const pad = { top: 24, right: 8, bottom: 28, left: 8 };
  const data = conditions.map((condition) => ({ condition, value: values[condition.id]?.[metric.id] }));
  const max = Math.max(...data.map((item) => item.value ?? 0), metric.unit === "%" ? 1 : 0) || 1;
  const band = (width - pad.left - pad.right) / data.length;
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", metric.label);

  const axis = document.createElementNS(svgNs, "line");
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
    const bar = document.createElementNS(svgNs, "path");
    const radius = Math.min(4, barHeight, barWidth / 2);
    bar.setAttribute(
      "d",
      `M${x},${y + barHeight} V${y + radius} Q${x},${y} ${x + radius},${y} H${x + barWidth - radius} Q${x + barWidth},${y} ${x + barWidth},${y + radius} V${y + barHeight} Z`,
    );
    bar.setAttribute("class", "bar");
    bar.setAttribute("tabindex", "0");
    const shown = formatValue(item.value, metric.unit);
    bar.addEventListener("pointermove", (event) => showTooltip(event, shown, `${item.condition.id}: ${item.condition.label}`));
    bar.addEventListener("focus", (event) => showTooltip(event, shown, `${item.condition.id}: ${item.condition.label}`));
    bar.addEventListener("pointerleave", hideTooltip);
    bar.addEventListener("blur", hideTooltip);
    svg.append(bar);

    const value = document.createElementNS(svgNs, "text");
    value.setAttribute("class", "value");
    value.setAttribute("x", x + barWidth / 2);
    value.setAttribute("y", y - 6);
    value.setAttribute("text-anchor", "middle");
    value.textContent = shown;
    const label = document.createElementNS(svgNs, "text");
    label.setAttribute("x", x + barWidth / 2);
    label.setAttribute("y", height - 10);
    label.setAttribute("text-anchor", "middle");
    label.textContent = item.condition.id;
    svg.append(value, label);
  });

  const figure = document.createElement("div");
  figure.className = "chart";
  const title = document.createElement("h3");
  title.textContent = metric.label;
  figure.append(title, svg);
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
  const strong = document.createElement("strong");
  strong.textContent = value;
  tooltip.replaceChildren(strong, document.createTextNode(label));
  const box = event.target.getBoundingClientRect();
  tooltip.style.left = `${(event.clientX || box.left) + 12}px`;
  tooltip.style.top = `${(event.clientY || box.top) - 12}px`;
  tooltip.hidden = false;
}

// ----- Hide the chart tooltip -----
function hideTooltip() {
  $("tooltip").hidden = true;
}

// ----- Benchmark section: small multiples plus the same numbers as a table -----
async function loadResults() {
  const response = await fetch("/api/results");
  const results = await response.json();
  const charts = $("charts");

  if (!results.metrics || !results.conditions?.length) {
    charts.textContent = "Results appear here after the eval run.";
    return;
  }
  charts.replaceChildren(...results.metrics.map((metric) => drawChart(metric, results.conditions, results.values)));

  const table = $("results-table");
  addRow(table, ["Condition", ...results.metrics.map((metric) => metric.label)], "th");
  for (const condition of results.conditions) {
    addRow(table, [
      `${condition.id}: ${condition.label}`,
      ...results.metrics.map((metric) => formatValue(results.values[condition.id]?.[metric.id], metric.unit)),
    ]);
  }
}

// ----- Wire buttons, inputs and drag and drop -----
function bindControls() {
  $("open-folder").onclick = openFolder;
  $("folder-input").onchange = (event) => confirmProject(filesFromInput(event.target.files));
  $("clone-github").onclick = () => sendJson({ type: "codebase", mode: "github", url: $("github-url").value });
  $("no-codebase").onclick = () => {
    sendJson({ type: "codebase", mode: "none" });
    addLine("status", "No codebase: the skill will skip the repo step.");
  };
  $("demo-papers").onclick = () => {
    sendJson({ type: "papers", mode: "demo" });
    state.papersChosen = true;
    addLine("status", "Using the 22 demo papers from the cache.");
  };
  $("open-pdfs").onclick = () => $("pdf-input").click();
  $("pdf-input").onchange = (event) => choosePdfs(event.target.files);

  const drop = $("step-papers");
  drop.ondragover = (event) => {
    event.preventDefault();
    drop.classList.add("drop");
  };
  drop.ondragleave = () => drop.classList.remove("drop");
  drop.ondrop = (event) => {
    event.preventDefault();
    drop.classList.remove("drop");
    choosePdfs(event.dataTransfer.files);
  };

  $("run").onclick = () => {
    const question = $("question").value.trim();
    if (!question) return addLine("error", "Write a question first.");
    if (!state.papersChosen) return addLine("error", "Choose the demo papers or upload PDFs first.");
    $("run").disabled = true;
    sendJson({ type: "run", question });
  };

  $("mcp-command").textContent = `claude mcp add --transport http a-better-goal-mode ${location.origin}/mcp --header "Authorization: Bearer <token>"`;
}

bindControls();
connect();
loadResults();
