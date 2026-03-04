/* =============================================
   Agent Swarm Dashboard — dashboard.js
   Talks to Flask backend via /api/teams + /api/stream (SSE)
   ============================================= */

"use strict";

// ─── Agent color palette (Catppuccin Mocha) ───────────────────────────────
const AGENT_COLORS = [
  "#89b4fa", // blue
  "#cba6f7", // mauve
  "#fab387", // peach
  "#f9e2af", // yellow
  "#94e2d5", // teal
  "#a6e3a1", // green
  "#f38ba8", // red
  "#f2cdcd", // flamingo
];

// ─── State ────────────────────────────────────────────────────────────────
let state = {
  teams: {},
  selectedTeam: null,
  agentColorMap: {},    // agent-name → color
  colorIndex: 0,
  layout: localStorage.getItem("dashboard-layout") || "graph",
  viewMode: "single",  // "single" or "all"
};

// ─── DOM refs ─────────────────────────────────────────────────────────────
const teamSelect   = document.getElementById("team-select");
const statusDot    = document.getElementById("status-dot");
const statusLabel  = document.getElementById("status-label");
const globalEmpty  = document.getElementById("global-empty");
const agentCount   = document.getElementById("agent-count");
const taskCount    = document.getElementById("task-count");
const feedCount    = document.getElementById("feed-count");
const feedList     = document.getElementById("feed-list");
const feedEmpty    = document.getElementById("feed-empty");
const kanbanEmpty  = document.getElementById("kanban-empty");
const cardsEl = {
  pending:    document.getElementById("cards-pending"),
  inprogress: document.getElementById("cards-inprogress"),
  completed:  document.getElementById("cards-completed"),
};
const badgeEl = {
  pending:    document.getElementById("badge-pending"),
  inprogress: document.getElementById("badge-inprogress"),
  completed:  document.getElementById("badge-completed"),
};
const dashboard = document.querySelector(".dashboard");
const overviewScroll = document.getElementById("overview-scroll");
const allTeamsBtn    = document.getElementById("all-teams-btn");

// ─── Color assignment ─────────────────────────────────────────────────────
function getAgentColor(agentName) {
  if (!agentName) return AGENT_COLORS[0];
  if (!state.agentColorMap[agentName]) {
    state.agentColorMap[agentName] =
      AGENT_COLORS[state.colorIndex % AGENT_COLORS.length];
    state.colorIndex++;
  }
  return state.agentColorMap[agentName];
}

// ─── API ──────────────────────────────────────────────────────────────────
async function fetchTeams() {
  try {
    const res = await fetch("/api/teams");
    const json = await res.json();
    return json.teams || {};
  } catch (e) {
    console.error("fetchTeams failed:", e);
    return {};
  }
}

async function fetchOverview() {
  try {
    const res = await fetch("/api/overview");
    const json = await res.json();
    return json.teams || [];
  } catch (e) {
    console.error("fetchOverview failed:", e);
    return [];
  }
}

async function fetchSessions() {
  try {
    const res = await fetch("/api/sessions");
    const json = await res.json();
    return json.sessions || [];
  } catch (e) {
    console.error("fetchSessions failed:", e);
    return [];
  }
}

// ─── Team Select ──────────────────────────────────────────────────────────
function populateTeamSelect(teams) {
  const names = Object.keys(teams);
  const current = teamSelect.value;

  // Rebuild options
  teamSelect.innerHTML = '<option value="">-- Team waehlen --</option>';
  names.forEach(name => {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    teamSelect.appendChild(opt);
  });

  // Restore or auto-select
  if (current && names.includes(current)) {
    teamSelect.value = current;
  } else if (names.length === 1) {
    teamSelect.value = names[0];
  }

  state.selectedTeam = teamSelect.value || null;
}

teamSelect.addEventListener("change", () => {
  state.selectedTeam = teamSelect.value || null;
  renderAll();
});

function renderTeamOverview(overviewTeams, sessions) {
  overviewScroll.innerHTML = "";

  overviewTeams.forEach(team => {
    const card = document.createElement("div");
    card.className = "team-card" +
      (state.viewMode === "single" && state.selectedTeam === team.name ? " selected" : "");
    card.innerHTML = `
      <div class="team-card-dot ${team.active ? 'active' : 'idle'}"></div>
      <div class="team-card-info">
        <div class="team-card-name">${escHtml(team.name)}</div>
        <div class="team-card-stats">${team.agent_count} Agents · ${team.task_count} Tasks${sessions.length > 0 ? ' · ' + sessions.length + ' Sessions' : ''}</div>
      </div>
    `;
    card.addEventListener("click", () => {
      state.viewMode = "single";
      state.selectedTeam = team.name;
      teamSelect.value = team.name;
      allTeamsBtn.classList.remove("active");
      renderTeamOverview(overviewTeams, sessions);
      renderAll();
    });
    overviewScroll.appendChild(card);
  });
}

allTeamsBtn.addEventListener("click", () => {
  state.viewMode = state.viewMode === "all" ? "single" : "all";
  allTeamsBtn.classList.toggle("active", state.viewMode === "all");
  if (state.viewMode === "all") {
    teamSelect.value = "";
    state.selectedTeam = null;
  }
  renderAll();
});

// ─── Main Render ──────────────────────────────────────────────────────────
function renderAll() {
  const teams = state.teams;
  const hasTeams = Object.keys(teams).length > 0;

  if (!hasTeams) {
    globalEmpty.style.display = "flex";
    return;
  }
  globalEmpty.style.display = "none";

  if (state.viewMode === "all") {
    // Aggregate all teams
    const allTasks = [];
    const allMessages = [];
    const mergedTeamData = { config: { agents: [] }, tasks: [], messages: [] };

    Object.entries(teams).forEach(([teamName, teamData]) => {
      // Merge agents with team prefix for uniqueness
      const config = teamData.config || {};
      if (Array.isArray(config.members)) {
        config.members.forEach(m => {
          mergedTeamData.config.agents.push({
            name: m.name || m,
            _team: teamName,
          });
        });
      }
      // Merge tasks
      (teamData.tasks || []).forEach(t => {
        allTasks.push({ ...t, _team: teamName });
      });
      // Merge messages
      (teamData.messages || []).forEach(m => {
        allMessages.push({ ...m, _team: teamName });
      });
    });

    // Sort messages by timestamp (newest first)
    allMessages.sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));
    mergedTeamData.tasks = allTasks;
    mergedTeamData.messages = allMessages.slice(0, 50);

    renderGraph(mergedTeamData);
    renderKanban(mergedTeamData.tasks);
    renderFeed(mergedTeamData.messages);
    return;
  }

  // Single team mode
  const teamData = state.selectedTeam ? teams[state.selectedTeam] : null;
  if (!teamData) {
    renderEmptyGraph();
    renderKanban([]);
    renderFeed([]);
    return;
  }

  renderGraph(teamData);
  renderKanban(teamData.tasks || []);
  renderFeed(teamData.messages || []);
}

// ─── Graph (D3 Force) ─────────────────────────────────────────────────────
let simulation = null;

function renderEmptyGraph() {
  const svg = d3.select("#agent-graph");
  svg.selectAll("*").remove();
  agentCount.textContent = "0";
}

function deriveAgentsFromData(teamData) {
  // Build agent list from config or infer from tasks/messages
  const config = teamData.config || {};
  const agents = {};

  // From config.agents if present
  if (Array.isArray(config.agents)) {
    config.agents.forEach(a => {
      const name = a.name || a;
      agents[name] = { name, state: "idle" };
    });
  }

  // From config.members (Claude Code team format)
  if (Array.isArray(config.members)) {
    config.members.forEach(m => {
      const name = m.name || m;
      if (!agents[name]) agents[name] = { name, state: "idle" };
    });
  }

  // From tasks — infer owner state
  (teamData.tasks || []).forEach(task => {
    const owner = task.owner || task.assignee || task.agent;
    if (!owner) return;
    if (!agents[owner]) agents[owner] = { name: owner, state: "idle" };
    if (task.status === "in_progress") agents[owner].state = "working";
    else if (task.status === "completed" && agents[owner].state !== "working") {
      agents[owner].state = "done";
    }
  });

  // From messages — ensure senders exist
  (teamData.messages || []).forEach(msg => {
    const sender = msg.sender || msg.from || msg.agent;
    if (sender && !agents[sender]) {
      agents[sender] = { name: sender, state: "idle" };
    }
  });

  return Object.values(agents);
}

function renderGraph(teamData) {
  const container = document.getElementById("graph-container");
  const svg = d3.select("#agent-graph");
  svg.selectAll("*").remove();

  const W = container.clientWidth;
  const H = container.clientHeight;
  svg.attr("viewBox", `0 0 ${W} ${H}`);

  const agents = deriveAgentsFromData(teamData);
  agentCount.textContent = agents.length;

  if (agents.length === 0) return;

  // Nodes
  const nodes = agents.map(a => ({ ...a, id: a.name }));

  // Edges: connect agents that share tasks (simple: connect all sequentially for viz)
  const links = [];
  for (let i = 0; i < nodes.length - 1; i++) {
    links.push({ source: nodes[i].id, target: nodes[i + 1].id });
  }

  simulation = d3.forceSimulation(nodes)
    .force("link", d3.forceLink(links).id(d => d.id).distance(90))
    .force("charge", d3.forceManyBody().strength(-220))
    .force("center", d3.forceCenter(W / 2, H / 2))
    .force("collision", d3.forceCollide(38));

  // Draw links
  const link = svg.append("g")
    .selectAll("line")
    .data(links)
    .join("line")
    .attr("class", "link-line");

  // Draw nodes
  const node = svg.append("g")
    .selectAll("g")
    .data(nodes)
    .join("g")
    .attr("class", "node-group");

  node.append("circle")
    .attr("class", d => "node-circle" + (d.state === "working" ? " node-working" : ""))
    .attr("r", 22)
    .attr("fill", d => {
      if (d.state === "working") return getAgentColor(d.name);
      if (d.state === "done")    return "#a6e3a1";
      return "#45475a";
    })
    .attr("stroke", d => getAgentColor(d.name))
    .attr("stroke-opacity", d => d.state === "idle" ? 0.4 : 1);

  // Pulsing animation for working nodes — add a second circle
  node.filter(d => d.state === "working")
    .append("circle")
    .attr("r", 22)
    .attr("fill", "none")
    .attr("stroke", d => getAgentColor(d.name))
    .attr("stroke-width", 3)
    .attr("opacity", 0.6)
    .style("animation", "node-pulse 2s ease-in-out infinite");

  node.append("text")
    .attr("class", "node-label")
    .attr("dy", "0.35em")
    .text(d => d.name.length > 8 ? d.name.slice(0, 7) + "…" : d.name);

  simulation.on("tick", () => {
    link
      .attr("x1", d => d.source.x)
      .attr("y1", d => d.source.y)
      .attr("x2", d => d.target.x)
      .attr("y2", d => d.target.y);

    node.attr("transform", d =>
      `translate(${Math.max(28, Math.min(W - 28, d.x))},${Math.max(28, Math.min(H - 28, d.y))})`
    );
  });
}

// ─── Kanban ───────────────────────────────────────────────────────────────
function renderKanban(tasks) {
  const byStatus = { pending: [], in_progress: [], completed: [] };

  tasks.forEach(t => {
    const s = t.status || "pending";
    if (byStatus[s]) byStatus[s].push(t);
    else byStatus["pending"].push(t);
  });

  const hasTasks = tasks.length > 0;
  kanbanEmpty.style.display = hasTasks ? "none" : "flex";
  document.getElementById("kanban-container").style.display = hasTasks ? "flex" : "none";
  taskCount.textContent = tasks.length;

  renderColumn("pending",    byStatus.pending);
  renderColumn("inprogress", byStatus.in_progress);
  renderColumn("completed",  byStatus.completed);
}

function renderColumn(key, tasks) {
  const el = cardsEl[key];
  el.innerHTML = "";
  badgeEl[key].textContent = tasks.length;

  tasks.forEach(t => {
    const card = document.createElement("div");
    const isInProgress = (t.status === "in_progress");
    card.className = "task-card" + (isInProgress ? " in-progress" : "");

    const owner = t.owner || t.assignee || t.agent || "";
    const color = getAgentColor(owner);
    card.style.borderLeftColor = color;

    const subject = t.subject || t.title || t.description || t.id || "Unbekannt";
    const activeForm = isInProgress && t.activeForm ? t.activeForm : "";

    card.innerHTML = `
      <div class="task-subject" title="${escHtml(subject)}">${escHtml(subject)}</div>
      <div class="task-meta">
        ${owner ? `<span class="owner-badge" style="background:${color};color:#1e1e2e">${escHtml(owner)}</span>` : ""}
        ${activeForm ? `<span class="task-form">${escHtml(activeForm)}</span>` : ""}
      </div>
    `;
    el.appendChild(card);
  });
}

// ─── Activity Feed ────────────────────────────────────────────────────────
function renderFeed(messages) {
  feedList.innerHTML = "";
  feedCount.textContent = messages.length;

  const hasMessages = messages.length > 0;
  feedEmpty.style.display = hasMessages ? "none" : "flex";

  messages.forEach(msg => {
    const agent  = msg.sender || msg.from || msg.agent || "?";
    const color  = getAgentColor(agent);
    const ts     = msg.timestamp ? relativeTime(msg.timestamp) : "";
    const text   = extractText(msg);
    const isIdle = msg.idle === true;

    const item = document.createElement("div");
    item.className = "message-item" + (isIdle ? " idle" : "");
    item.style.borderLeftColor = color;

    item.innerHTML = `
      <div class="msg-header">
        <span class="msg-agent" style="color:${color}">${escHtml(agent)}</span>
        <span class="msg-time">${escHtml(ts)}</span>
      </div>
      <div class="msg-text" title="${escHtml(text)}">${escHtml(truncate(text, 90))}</div>
    `;
    feedList.appendChild(item);
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────
function extractText(msg) {
  if (msg.summary) return msg.summary;
  const raw = msg.text || msg.content || msg.message || "";
  if (typeof raw !== "string") return JSON.stringify(raw).slice(0, 120);
  // Try to parse JSON text
  try {
    const parsed = JSON.parse(raw);
    return parsed.summary || parsed.text || parsed.content || raw;
  } catch (_) {
    return raw;
  }
}

function truncate(str, len) {
  if (!str) return "";
  str = String(str);
  return str.length > len ? str.slice(0, len) + "…" : str;
}

function escHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function relativeTime(ts) {
  try {
    const date = new Date(ts);
    const diff = (Date.now() - date.getTime()) / 1000;
    if (diff < 60)   return `${Math.floor(diff)}s`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
    return `${Math.floor(diff / 86400)}d`;
  } catch (_) {
    return "";
  }
}

// ─── SSE ──────────────────────────────────────────────────────────────────
function getCurrentTeamData() {
  if (state.viewMode === "all") {
    // Aggregate all teams for "all" mode
    const allTasks = [];
    const allMessages = [];
    Object.values(state.teams).forEach(td => {
      allTasks.push(...(td.tasks || []));
      allMessages.push(...(td.messages || []));
    });
    allMessages.sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));
    return { tasks: allTasks, messages: allMessages.slice(0, 50) };
  }
  return state.selectedTeam ? state.teams[state.selectedTeam] : null;
}

function connectSSE() {
  const es = new EventSource("/api/stream");

  es.onopen = () => {
    statusDot.className   = "status-dot connected";
    statusLabel.textContent = "Verbunden";
  };

  // Granular event handlers
  es.addEventListener("task_changed", async () => {
    const teams = await fetchTeams();
    state.teams = teams;
    const teamData = getCurrentTeamData();
    if (teamData) renderKanban(teamData.tasks || []);
  });

  es.addEventListener("message_new", async () => {
    const teams = await fetchTeams();
    state.teams = teams;
    const teamData = getCurrentTeamData();
    if (teamData) renderFeed(teamData.messages || []);
  });

  es.addEventListener("team_changed", async () => {
    await refresh();
  });

  // Fallback for untyped events (backwards compat)
  es.addEventListener("update", async () => {
    await refresh();
  });

  // Also handle legacy onmessage for old-format events
  es.onmessage = async (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.type === "update") {
        await refresh();
      }
    } catch (_) {}
  };

  es.onerror = () => {
    statusDot.className   = "status-dot disconnected";
    statusLabel.textContent = "Getrennt";
    es.close();
    setTimeout(connectSSE, 5000);
  };
}

// ─── Layout Toggle ─────────────────────────────────────────────────────
function setLayout(mode) {
  state.layout = mode;
  localStorage.setItem("dashboard-layout", mode);

  // Update CSS class on dashboard
  dashboard.classList.remove("layout-graph", "layout-task", "layout-feed");
  dashboard.classList.add("layout-" + mode);

  // Update active button
  document.querySelectorAll(".layout-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.layout === mode);
  });
}

// ─── D3 Graph Resize ───────────────────────────────────────────────────
function handleGraphResize() {
  if (!simulation) return;

  const container = document.getElementById("graph-container");
  const W = container.clientWidth;
  const H = container.clientHeight;
  if (W < 10 || H < 10) return;

  const svg = d3.select("#agent-graph");
  svg.attr("viewBox", `0 0 ${W} ${H}`);

  const minDim = Math.min(W, H);

  // Scale node dimensions based on container size
  const nodeRadius = Math.max(12, Math.min(22, minDim / 15));
  const collideRadius = nodeRadius + 16;
  const linkDistance = Math.max(50, Math.min(90, minDim / 4));
  const fontSize = Math.max(8, Math.min(11, minDim / 40));
  const maxLabelLen = minDim < 250 ? 5 : minDim < 400 ? 7 : 10;

  // Update forces
  simulation.force("center", d3.forceCenter(W / 2, H / 2));
  simulation.force("collision", d3.forceCollide(collideRadius));
  simulation.force("link", d3.forceLink(simulation.force("link").links())
    .id(d => d.id).distance(linkDistance));

  // Update node rendering
  svg.selectAll(".node-circle").attr("r", nodeRadius);

  // Update pulse circles to match node radius
  svg.selectAll(".node-group").each(function(d) {
    const pulseCircles = d3.select(this).selectAll("circle").filter(function() {
      return d3.select(this).attr("fill") === "none";
    });
    pulseCircles.attr("r", nodeRadius);
  });

  // Scale labels
  svg.selectAll(".node-label")
    .style("font-size", fontSize + "px")
    .text(d => d.name.length > maxLabelLen
      ? d.name.slice(0, maxLabelLen - 1) + "…"
      : d.name);

  // Constrain nodes to bounds on tick
  simulation.on("tick", () => {
    svg.selectAll(".link-line")
      .attr("x1", d => d.source.x)
      .attr("y1", d => d.source.y)
      .attr("x2", d => d.target.x)
      .attr("y2", d => d.target.y);

    const pad = nodeRadius + 6;
    svg.selectAll(".node-group").attr("transform", d =>
      `translate(${Math.max(pad, Math.min(W - pad, d.x))},${Math.max(pad, Math.min(H - pad, d.y))})`
    );
  });

  simulation.alpha(0.3).restart();
}

// ResizeObserver on graph container (debounced)
(function setupResizeObserver() {
  const container = document.getElementById("graph-container");
  let rafId = null;
  const observer = new ResizeObserver(() => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      handleGraphResize();
      rafId = null;
    });
  });
  observer.observe(container);
})();

// Toggle button click handlers
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".layout-btn");
  if (btn && btn.dataset.layout) {
    setLayout(btn.dataset.layout);
  }
});

// ─── Refresh ──────────────────────────────────────────────────────────────
async function refresh() {
  const [teams, overview, sessions] = await Promise.all([
    fetchTeams(), fetchOverview(), fetchSessions()
  ]);
  state.teams = teams;
  populateTeamSelect(teams);
  renderTeamOverview(overview, sessions);
  renderAll();
}

// ─── Init ─────────────────────────────────────────────────────────────────
(async function init() {
  setLayout(state.layout);
  await refresh();
  connectSSE();
  // Periodic refresh as fallback (every 30s)
  setInterval(refresh, 30_000);
})();
