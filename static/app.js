/* AI Data Agent Studio — Frontend Controller (zero external deps) */

const VIEW_META = {
  dashboard: {
    title: "Dashboard",
    subtitle: "Live store performance & customer health from store.db",
  },
  chat: {
    title: "AI Analyst Chat",
    subtitle: "Ask natural-language questions powered by Gemini function calling",
  },
  database: {
    title: "Database Explorer",
    subtitle: "Search, filter, sort, and inspect all SQLite tables & schemas",
  },
  sql: {
    title: "SQL Console",
    subtitle: "Execute safe read-only SELECT queries directly on store.db",
  },
};

const SUGGESTED_PROMPTS = [
  "Which are the top 5 best-selling products by revenue?",
  "Who are the repeat customers who haven't ordered in the last 45 days?",
  "What is the total revenue by product category?",
  "Which city generated the highest revenue?",
  "How many orders were cancelled or returned?",
  "Who is the single highest-spending customer?",
];

const SQL_TEMPLATES = [
  {
    label: "Revenue by Category",
    sql: `SELECT p.category,\n       COUNT(DISTINCT o.id) AS orders,\n       SUM(oi.quantity) AS units_sold,\n       SUM(oi.quantity * oi.unit_price) AS revenue\nFROM order_items oi\nJOIN orders o ON o.id = oi.order_id\nJOIN products p ON p.id = oi.product_id\nWHERE o.status NOT IN ('cancelled', 'returned')\nGROUP BY p.category\nORDER BY revenue DESC;`,
  },
  {
    label: "Top 10 Customers",
    sql: `SELECT c.name,\n       c.city,\n       COUNT(DISTINCT o.id) AS orders,\n       SUM(oi.quantity * oi.unit_price) AS total_spent\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nJOIN order_items oi ON oi.order_id = o.id\nWHERE o.status NOT IN ('cancelled', 'returned')\nGROUP BY c.id\nORDER BY total_spent DESC\nLIMIT 10;`,
  },
  {
    label: "At-Risk Repeat Buyers (45+ days)",
    sql: `SELECT c.name,\n       c.city,\n       COUNT(DISTINCT o.id) AS orders,\n       MAX(o.created_at) AS last_order,\n       CAST(julianday('now', 'localtime') - julianday(MAX(o.created_at)) AS INTEGER) AS days_idle\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nGROUP BY c.id\nHAVING orders >= 3 AND days_idle >= 45\nORDER BY days_idle DESC;`,
  },
  {
    label: "Order Status Breakdown",
    sql: `SELECT status,\n       COUNT(*) AS order_count,\n       ROUND(COUNT(*) * 100.0 / (SELECT COUNT(*) FROM orders), 1) AS pct\nFROM orders\nGROUP BY status\nORDER BY order_count DESC;`,
  },
  {
    label: "Inspect Table Schemas",
    sql: `SELECT name, sql\nFROM sqlite_master\nWHERE type = 'table'\nORDER BY name;`,
  },
];

const STATUS_BADGE = {
  delivered: "badge-success",
  shipped: "badge-info",
  cancelled: "badge-danger",
  returned: "badge-warning",
};

const STATUS_COLORS = {
  delivered: "#10b981",
  shipped: "#0ea5e9",
  returned: "#f59e0b",
  cancelled: "#f43f5e",
};

const CHART_PALETTE = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#14b8a6", "#f97316"];

const state = {
  view: "dashboard",
  days: "all",
  excludeNonRevenue: true,
  schema: null,
  status: null,
  explorer: {
    table: "customers",
    search: "",
    filterVal: "",
    sortBy: "",
    sortDir: "asc",
    page: 1,
    pageSize: 15,
    lastData: null,
  },
  chat: {
    sessionId: null,
    messages: [],
    sending: false,
  },
  sql: {
    lastResult: null,
  },
};

/* Helpers */
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatINR(amount) {
  const num = Number(amount || 0);
  return "₹" + num.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

function formatNum(value) {
  return Number(value || 0).toLocaleString("en-IN");
}

function formatMonth(ym) {
  if (!ym || !ym.includes("-")) return ym || "";
  const [y, m] = ym.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const idx = parseInt(m, 10) - 1;
  return `${names[idx] || m} '${y.slice(2)}`;
}

function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  $("#toastContainer").appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function downloadCsv(filename, columns, rows) {
  const escapeCell = (v) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    columns.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(",")),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function showTooltip(evt, html) {
  const tip = $("#chartTooltip");
  tip.innerHTML = html;
  tip.classList.remove("hidden");
  const pad = 12;
  let x = evt.clientX + pad;
  let y = evt.clientY - tip.offsetHeight - pad;
  if (x + tip.offsetWidth > window.innerWidth - 10) x = evt.clientX - tip.offsetWidth - pad;
  if (y < 10) y = evt.clientY + pad;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function hideTooltip() {
  $("#chartTooltip").classList.add("hidden");
}

function debounce(fn, ms = 220) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function loadLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

/* Safe lightweight Markdown renderer for Gemini answers */
function renderMarkdown(md) {
  const text = String(md || "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";

  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  const lines = text.split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && /^[\|\s:-]+$/.test(lines[i + 1].trim())) {
      const parseRow = (r) =>
        r
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim());
      const headers = parseRow(lines[i]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }
      html.push(
        `<table><thead><tr>${headers.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead>` +
          `<tbody>${bodyRows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      );
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(`<li>${inline(lines[i].trim().replace(/^[-*]\s+/, ""))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Paragraph
    const para = [];
    while (i < lines.length && lines[i].trim() && !lines[i].trim().startsWith("|") && !/^[-*]\s+/.test(lines[i].trim())) {
      para.push(inline(lines[i].trim()));
      i++;
    }
    html.push(`<p>${para.join("<br>")}</p>`);
  }

  return html.join("");
}

/* Theme */
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  saveLocal("aida_theme", theme);
  $("#themeToggleIcon").textContent = theme === "dark" ? "☀️" : "🌙";
  $("#themeToggleLabel").textContent = theme === "dark" ? "Light mode" : "Dark mode";
}

/* Navigation */
function switchView(viewName, updateHash = true) {
  if (!VIEW_META[viewName]) viewName = "dashboard";
  state.view = viewName;

  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
  $("#pageTitle").textContent = VIEW_META[viewName].title;
  $("#pageSubtitle").textContent = VIEW_META[viewName].subtitle;

  if (updateHash) history.replaceState(null, "", `#${viewName}`);
  $("#sidebar").classList.remove("open");
  $("#sidebarBackdrop").classList.remove("open");

  if (viewName === "database" && !state.explorer.lastData) {
    loadSchema().then(() => loadTableData());
  }
}

/* API */
const API_BASE = (window.API_BASE_URL || "").replace(/\/+$/, "");

async function apiGet(url) {
  const res = await fetch(`${API_BASE}${url}`);
  return res.json();
}

async function apiPost(url, body) {
  const res = await fetch(`${API_BASE}${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

/* Status */
async function loadStatus() {
  try {
    const data = await apiGet("/api/status");
    state.status = data;

    const db = data.database;
    if (db.exists) {
      $("#dbStatusBadge").textContent = "Read-Only";
      $("#dbStatusBadge").className = "badge badge-success";
      $("#dbStatusMeta").textContent = `${db.name} · ${formatNum(db.total_records)} rows · ${db.size_kb} KB`;
    } else {
      $("#dbStatusBadge").textContent = "Missing";
      $("#dbStatusBadge").className = "badge badge-danger";
      $("#dbStatusMeta").textContent = "Run setup_db.py";
    }

    const ag = data.agent;
    $("#agentModelMeta").textContent = ag.model;
    const dot = $("#agentNavDot");
    const banner = $("#agentSetupBanner");

    if (ag.ready) {
      $("#agentStatusBadge").textContent = "Ready";
      $("#agentStatusBadge").className = "badge badge-success";
      dot.className = "nav-dot ready";
      $("#chatStatusText").textContent = `Connected · Model: ${ag.model} · Read-only SQLite tool`;
      banner.classList.add("hidden");
    } else {
      $("#agentStatusBadge").textContent = "Setup needed";
      $("#agentStatusBadge").className = "badge badge-warning";
      dot.className = "nav-dot warn";
      $("#chatStatusText").textContent = `Model: ${ag.model} · Setup required for live chat`;
      banner.textContent = ag.reason || "Gemini agent is not configured.";
      banner.classList.remove("hidden");
    }
  } catch (err) {
    toast("Failed to load server status");
  }
}

/* Dashboard */
async function loadDashboard() {
  try {
    const params = new URLSearchParams({
      days: state.days,
      exclude_non_revenue: state.excludeNonRevenue ? "1" : "0",
    });
    const data = await apiGet(`/api/dashboard?${params}`);
    if (!data.ok) return;

    const k = data.kpis;
    $("#kpiRevenue").textContent = formatINR(k.total_revenue);
    $("#kpiAov").textContent = `Avg order value: ${formatINR(k.avg_order_value)}`;
    $("#kpiOrders").textContent = formatNum(k.total_orders);
    $("#kpiOrdersSub").textContent = `${formatNum(k.revenue_orders)} counted in revenue`;
    $("#kpiCustomers").textContent = formatNum(k.active_customers);
    $("#kpiCustomersSub").textContent = `of ${formatNum(k.total_customers)} registered customers`;
    $("#kpiUnits").textContent = formatNum(k.units_sold);
    $("#kpiCancelRate").textContent = `Cancel/return rate: ${k.cancel_return_rate}%`;

    $("#trendBadge").textContent = `${data.monthly_trend.length} months`;
    renderMonthlyTrendChart(data.monthly_trend);
    renderOrderStatusDonut(data.status_counts);
    renderHorizontalBars("#categoryChart", data.revenue_by_category, "category", "revenue", (d) => `${formatINR(d.revenue)} (${d.share}%)`);
    renderHorizontalBars("#cityChart", data.top_cities, "city", "revenue", (d) => `${formatINR(d.revenue)} · ${d.orders} ord`);

    renderTopProducts(data.top_products);
    renderAtRiskCustomers(data.at_risk_customers);
    renderRecentOrders(data.recent_orders);
  } catch (err) {
    toast("Failed to load dashboard data");
  }
}

function renderMonthlyTrendChart(series) {
  const container = $("#monthlyTrendChart");
  if (!series || !series.length) {
    container.innerHTML = `<p class="muted-text" style="text-align:center;">No orders in selected range.</p>`;
    return;
  }

  const w = 640;
  const h = 230;
  const pad = { top: 20, right: 20, bottom: 34, left: 62 };
  const plotW = w - pad.left - pad.right;
  const plotH = h - pad.top - pad.bottom;

  const maxVal = Math.max(...series.map((d) => d.revenue), 1) * 1.12;
  const xStep = series.length > 1 ? plotW / (series.length - 1) : plotW / 2;

  const pts = series.map((d, i) => ({
    ...d,
    x: pad.left + (series.length > 1 ? i * xStep : plotW / 2),
    y: pad.top + plotH - (d.revenue / maxVal) * plotH,
  }));

  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath =
    `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} ` +
    `L${pts[0].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;

  const gridLines = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const y = pad.top + plotH - f * plotH;
      const val = Math.round(maxVal * f);
      return `
        <line x1="${pad.left}" y1="${y}" x2="${w - pad.right}" y2="${y}" stroke="var(--border)" stroke-dasharray="${f === 0 ? "none" : "4 4"}" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" font-size="10.5" fill="var(--text-muted)" font-family="var(--font-mono)">${val >= 1000 ? `${Math.round(val / 1000)}k` : val}</text>
      `;
    })
    .join("");

  const xLabels = pts
    .map((p, i) => {
      if (series.length > 8 && i % 2 !== 0 && i !== series.length - 1) return "";
      return `<text x="${p.x}" y="${h - 10}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">${formatMonth(p.month)}</text>`;
    })
    .join("");

  const dots = pts
    .map(
      (p, i) => `
      <circle class="trend-dot" data-idx="${i}" cx="${p.x}" cy="${p.y}" r="4.5" fill="var(--primary)" stroke="var(--surface)" stroke-width="2" style="cursor:pointer;" />
      <circle class="trend-hit" data-idx="${i}" cx="${p.x}" cy="${p.y}" r="14" fill="transparent" style="cursor:pointer;" />
    `
    )
    .join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Monthly revenue trend chart">
      <defs>
        <linearGradient id="revAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.28" />
          <stop offset="100%" stop-color="var(--primary)" stop-opacity="0.01" />
        </linearGradient>
      </defs>
      ${gridLines}
      <path d="${areaPath}" fill="url(#revAreaGrad)" />
      <path d="${linePath}" fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
      ${xLabels}
      ${dots}
    </svg>
  `;

  container.querySelectorAll(".trend-hit").forEach((el) => {
    const d = pts[Number(el.dataset.idx)];
    el.addEventListener("mousemove", (e) => {
      showTooltip(
        e,
        `<strong>${formatMonth(d.month)}</strong><br>Revenue: ${formatINR(d.revenue)}<br>Orders: ${d.orders}`
      );
    });
    el.addEventListener("mouseleave", hideTooltip);
  });
}

function renderOrderStatusDonut(statusCounts) {
  const container = $("#orderStatusChart");
  const entries = Object.entries(statusCounts || {}).filter(([, c]) => c > 0);
  const total = entries.reduce((sum, [, c]) => sum + c, 0);

  if (!total) {
    container.innerHTML = `<p class="muted-text">No orders in selected range.</p>`;
    return;
  }

  const size = 166;
  const cx = size / 2;
  const cy = size / 2;
  const r = 62;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  const slices = entries
    .map(([status, count]) => {
      const frac = count / total;
      const len = frac * circ;
      const color = STATUS_COLORS[status] || "#94a3b8";
      const seg = `<circle class="donut-seg" data-status="${status}" data-count="${count}" data-pct="${(frac * 100).toFixed(1)}" cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" style="cursor:pointer;" />`;
      offset += len;
      return seg;
    })
    .join("");

  const legend = Object.keys(STATUS_COLORS)
    .map((status) => {
      const count = statusCounts[status] || 0;
      const pct = total ? ((count / total) * 100).toFixed(0) : 0;
      return `
        <div class="legend-item">
          <div class="legend-left">
            <span class="legend-dot" style="background:${STATUS_COLORS[status]}"></span>
            <span style="text-transform:capitalize;">${status}</span>
          </div>
          <span class="legend-val">${count} <span class="muted-text">(${pct}%)</span></span>
        </div>
      `;
    })
    .join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${size} ${size}" style="width:166px;height:166px;flex-shrink:0;" role="img" aria-label="Order status donut chart">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-hover)" stroke-width="22" />
      ${slices}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="22" font-weight="800" fill="var(--text)">${total}</text>
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">ORDERS</text>
    </svg>
    <div class="donut-legend">${legend}</div>
  `;

  container.querySelectorAll(".donut-seg").forEach((seg) => {
    seg.addEventListener("mousemove", (e) => {
      showTooltip(
        e,
        `<strong style="text-transform:capitalize;">${seg.dataset.status}</strong><br>${seg.dataset.count} orders (${seg.dataset.pct}%)`
      );
    });
    seg.addEventListener("mouseleave", hideTooltip);
  });
}

function renderHorizontalBars(selector, rows, labelKey, valueKey, formatRight) {
  const container = $(selector);
  if (!rows || !rows.length) {
    container.innerHTML = `<p class="muted-text" style="text-align:center;">No data available.</p>`;
    return;
  }
  const maxVal = Math.max(...rows.map((r) => r[valueKey]), 1);
  container.innerHTML = `
    <div class="hbar-list">
      ${rows
        .map((row, idx) => {
          const pct = Math.max(2, (row[valueKey] / maxVal) * 100);
          const color = CHART_PALETTE[idx % CHART_PALETTE.length];
          return `
            <div class="hbar-item">
              <div class="hbar-meta">
                <span class="hbar-label">${esc(row[labelKey])}</span>
                <span class="hbar-val">${esc(formatRight(row))}</span>
              </div>
              <div class="hbar-track">
                <div class="hbar-fill" style="width:${pct.toFixed(1)}%;background:${color};"></div>
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderTopProducts(rows) {
  const tbody = $("#topProductsTable tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No products sold in selected range.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td><strong>${esc(r.name)}</strong></td>
        <td><span class="badge badge-primary">${esc(r.category)}</span></td>
        <td class="num">${formatNum(r.units)}</td>
        <td class="num"><strong>${formatINR(r.revenue)}</strong></td>
      </tr>
    `
    )
    .join("");
}

function renderAtRiskCustomers(rows) {
  const tbody = $("#atRiskTable tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No at-risk repeat customers detected.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td><strong>${esc(r.name)}</strong><div class="gs-item-sub">${esc(r.city)}</div></td>
        <td class="num">${formatNum(r.order_count)}</td>
        <td class="num"><span class="badge badge-warning">${r.days_since}d</span></td>
        <td class="num">${formatINR(r.lifetime_spend)}</td>
      </tr>
    `
    )
    .join("");
}

function renderRecentOrders(rows) {
  const tbody = $("#recentOrdersTable tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No orders in selected range.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td class="mono">#${r.id}</td>
        <td><strong>${esc(r.customer_name)}</strong></td>
        <td>${esc(r.city)}</td>
        <td class="mono">${esc(r.created_at.slice(0, 10))}</td>
        <td class="num">${r.items}</td>
        <td class="num"><strong>${formatINR(r.total)}</strong></td>
        <td><span class="badge ${STATUS_BADGE[r.status] || "badge-muted"}">${esc(r.status)}</span></td>
      </tr>
    `
    )
    .join("");
}

/* Database Explorer */
async function loadSchema() {
  try {
    const data = await apiGet("/api/schema");
    if (!data.ok) return;
    state.schema = data.tables;
    renderTablePills();
    renderSchemaCards();
  } catch {
    toast("Failed to load schema");
  }
}

function renderTablePills() {
  if (!state.schema) return;
  $("#tablePills").innerHTML = Object.values(state.schema)
    .map(
      (t) => `
      <button class="table-pill ${t.name === state.explorer.table ? "active" : ""}" data-table="${esc(t.name)}">
        <span>${esc(t.name)}</span>
        <span class="pill-count">${formatNum(t.row_count)}</span>
      </button>
    `
    )
    .join("");

  $$("#tablePills .table-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.explorer.table = btn.dataset.table;
      state.explorer.search = "";
      state.explorer.filterVal = "";
      state.explorer.sortBy = "";
      state.explorer.sortDir = "asc";
      state.explorer.page = 1;
      $("#tableSearchInput").value = "";
      renderTablePills();
      loadTableData();
    });
  });
}

function renderSchemaCards() {
  if (!state.schema) return;
  $("#schemaGrid").innerHTML = Object.values(state.schema)
    .map(
      (t) => `
      <div class="schema-card">
        <div class="schema-card-head">
          <strong class="mono">${esc(t.name)}</strong>
          <span class="badge badge-muted">${formatNum(t.row_count)} rows</span>
        </div>
        <pre>${esc(t.sql)}</pre>
      </div>
    `
    )
    .join("");
}

async function loadTableData() {
  const ex = state.explorer;
  const meta = state.schema && state.schema[ex.table];
  const params = new URLSearchParams({
    search: ex.search,
    filter_col: meta && meta.filter_column ? meta.filter_column : "",
    filter_val: ex.filterVal,
    sort_by: ex.sortBy,
    sort_dir: ex.sortDir,
    page: String(ex.page),
    page_size: String(ex.pageSize),
  });

  try {
    const data = await apiGet(`/api/tables/${encodeURIComponent(ex.table)}?${params}`);
    if (!data.ok) return;
    ex.lastData = data;

    // Filter dropdown
    const filterSel = $("#tableFilterSelect");
    if (data.filter_column && data.filter_options.length) {
      filterSel.classList.remove("hidden");
      filterSel.innerHTML =
        `<option value="">All ${esc(data.filter_column)}s</option>` +
        data.filter_options
          .map(
            (opt) =>
              `<option value="${esc(opt)}" ${opt === ex.filterVal ? "selected" : ""}>${esc(opt)}</option>`
          )
          .join("");
    } else {
      filterSel.classList.add("hidden");
    }

    // Header
    const thead = $("#explorerTable thead");
    thead.innerHTML = `<tr>${data.columns
      .map((col) => {
        const isSorted = data.sort_by === col;
        const arrow = isSorted ? (data.sort_dir === "asc" ? " ▲" : " ▼") : "";
        return `<th data-col="${esc(col)}">${esc(col)}${arrow}</th>`;
      })
      .join("")}</tr>`;

    thead.querySelectorAll("th").forEach((th) => {
      th.addEventListener("click", () => {
        const col = th.dataset.col;
        if (ex.sortBy === col) {
          ex.sortDir = ex.sortDir === "asc" ? "desc" : "asc";
        } else {
          ex.sortBy = col;
          ex.sortDir = "asc";
        }
        ex.page = 1;
        loadTableData();
      });
    });

    // Body
    const tbody = $("#explorerTable tbody");
    if (!data.rows.length) {
      tbody.innerHTML = `<tr><td colspan="${data.columns.length}" class="empty-cell">No matching records found.</td></tr>`;
    } else {
      tbody.innerHTML = data.rows
        .map(
          (row) =>
            `<tr>${row
              .map((val, idx) => {
                const col = data.columns[idx];
                if (col === "status") {
                  return `<td><span class="badge ${STATUS_BADGE[val] || "badge-muted"}">${esc(val)}</span></td>`;
                }
                if (col === "category") {
                  return `<td><span class="badge badge-primary">${esc(val)}</span></td>`;
                }
                if (col === "price" || col === "unit_price") {
                  return `<td class="num">${formatINR(val)}</td>`;
                }
                if (col === "id" || col.endsWith("_id") || col === "quantity") {
                  return `<td class="num mono">${esc(val)}</td>`;
                }
                return `<td>${esc(val)}</td>`;
              })
              .join("")}</tr>`
        )
        .join("");
    }

    const start = data.total_rows ? (data.page - 1) * data.page_size + 1 : 0;
    const end = Math.min(data.page * data.page_size, data.total_rows);
    $("#explorerCountMeta").textContent = `Showing ${start}–${end} of ${formatNum(data.total_rows)} rows`;
    $("#pageIndicator").textContent = `Page ${data.page} / ${data.total_pages}`;
    $("#prevPageBtn").disabled = data.page <= 1;
    $("#nextPageBtn").disabled = data.page >= data.total_pages;
  } catch {
    toast("Failed to load table rows");
  }
}

/* Global Search */
async function runGlobalSearch(q) {
  const box = $("#globalSearchResults");
  if (!q.trim()) {
    box.classList.add("hidden");
    return;
  }
  try {
    const data = await apiGet(`/api/search?q=${encodeURIComponent(q.trim())}`);
    if (!data.ok || !data.total_matches) {
      box.innerHTML = `<div class="gs-empty">No matches for "${esc(q)}"</div>`;
      box.classList.remove("hidden");
      return;
    }

    const parts = [];
    const r = data.results;
    if (r.customers.length) {
      parts.push(`<div class="gs-group-title">Customers (${r.customers.length})</div>`);
      r.customers.forEach((c) => {
        parts.push(
          `<button class="gs-item" data-jump-table="customers" data-jump-q="${esc(c.name)}">
            <span><strong>${esc(c.name)}</strong><div class="gs-item-sub">${esc(c.email)} · ${esc(c.city)}</div></span>
            <span class="badge badge-muted">#${c.id}</span>
          </button>`
        );
      });
    }
    if (r.products.length) {
      parts.push(`<div class="gs-group-title">Products (${r.products.length})</div>`);
      r.products.forEach((p) => {
        parts.push(
          `<button class="gs-item" data-jump-table="products" data-jump-q="${esc(p.name)}">
            <span><strong>${esc(p.name)}</strong><div class="gs-item-sub">${esc(p.category)}</div></span>
            <span class="mono">${formatINR(p.price)}</span>
          </button>`
        );
      });
    }
    if (r.orders.length) {
      parts.push(`<div class="gs-group-title">Orders (${r.orders.length})</div>`);
      r.orders.forEach((o) => {
        parts.push(
          `<button class="gs-item" data-jump-table="orders" data-jump-q="${esc(o.id)}">
            <span><strong>Order #${o.id}</strong><div class="gs-item-sub">${esc(o.customer_name)} · ${esc(o.created_at.slice(0, 10))}</div></span>
            <span class="badge ${STATUS_BADGE[o.status] || "badge-muted"}">${esc(o.status)}</span>
          </button>`
        );
      });
    }
    if (r.order_items.length) {
      parts.push(`<div class="gs-group-title">Order Items (${r.order_items.length})</div>`);
      r.order_items.forEach((oi) => {
        parts.push(
          `<button class="gs-item" data-jump-table="order_items" data-jump-q="${esc(oi.order_id)}">
            <span><strong>${esc(oi.product_name)}</strong><div class="gs-item-sub">Order #${oi.order_id} · Qty ${oi.quantity}</div></span>
            <span class="mono">${formatINR(oi.unit_price)}</span>
          </button>`
        );
      });
    }

    box.innerHTML = parts.join("");
    box.classList.remove("hidden");

    box.querySelectorAll(".gs-item").forEach((btn) => {
      btn.addEventListener("click", async () => {
        box.classList.add("hidden");
        state.explorer.table = btn.dataset.jumpTable;
        state.explorer.search = btn.dataset.jumpQ;
        state.explorer.filterVal = "";
        state.explorer.page = 1;
        $("#tableSearchInput").value = btn.dataset.jumpQ;
        switchView("database");
        if (!state.schema) await loadSchema();
        renderTablePills();
        await loadTableData();
      });
    });
  } catch {
    box.classList.add("hidden");
  }
}

/* Chat */
function renderPromptLists() {
  $("#suggestedPrompts").innerHTML = SUGGESTED_PROMPTS.map(
    (p) => `<button class="prompt-pill" type="button">${esc(p)}</button>`
  ).join("");
  $("#sidePromptsList").innerHTML = SUGGESTED_PROMPTS.map(
    (p) => `<button class="quick-btn" type="button">${esc(p)}</button>`
  ).join("");

  $$("#suggestedPrompts .prompt-pill, #sidePromptsList .quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      sendChatMessage(btn.textContent);
    });
  });

  renderChatHistory();
}

function saveChatHistory(q) {
  let hist = loadLocal("aida_chat_history", []);
  hist = [q, ...hist.filter((x) => x !== q)].slice(0, 8);
  saveLocal("aida_chat_history", hist);
  renderChatHistory();
}

function renderChatHistory() {
  const hist = loadLocal("aida_chat_history", []);
  const el = $("#chatHistoryList");
  if (!hist.length) {
    el.innerHTML = `<p class="muted-text">Your recent questions will appear here.</p>`;
    return;
  }
  el.innerHTML = hist.map((q) => `<button class="quick-btn" type="button">${esc(q)}</button>`).join("");
  el.querySelectorAll(".quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => sendChatMessage(btn.textContent));
  });
}

function appendUserMessage(text) {
  $("#chatEmptyState")?.classList.add("hidden");
  const el = document.createElement("div");
  el.className = "msg msg-user";
  el.innerHTML = `<div class="msg-bubble">${esc(text)}</div>`;
  $("#chatMessages").appendChild(el);
  $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
}

function appendThinkingMessage() {
  const el = document.createElement("div");
  el.className = "msg msg-assistant";
  el.id = "thinkingMsg";
  el.innerHTML = `<div class="msg-bubble"><span class="thinking-dots"><span></span><span></span><span></span></span></div>`;
  $("#chatMessages").appendChild(el);
  $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
}

function appendAssistantMessage(data) {
  $("#thinkingMsg")?.remove();
  const el = document.createElement("div");
  el.className = "msg msg-assistant";

  const tracesHtml = (data.queries || [])
    .map(
      (q, i) => `
      <details class="sql-trace">
        <summary>
          <span>SQL Query #${i + 1} · ${q.ok ? `${q.row_count} row${q.row_count === 1 ? "" : "s"}` : "Error"} · ${q.elapsed_ms} ms</span>
          <span class="badge ${q.ok ? "badge-info" : "badge-danger"}">${q.ok ? "SELECT" : "FAILED"}</span>
        </summary>
        <div class="sql-trace-body">
          <pre class="sql-code">${esc(q.query)}</pre>
          <div style="display:flex;justify-content:flex-end;">
            <button class="link-btn open-in-sql" data-sql="${esc(q.query)}" type="button">Open in SQL Console →</button>
          </div>
          ${
            q.error
              ? `<div class="error-banner" style="margin:0;">${esc(q.error)}</div>`
              : q.columns && q.columns.length && q.rows.length
              ? `<div class="table-wrap" style="border:1px solid var(--border);border-radius:8px;">
                  <table class="data-table">
                    <thead><tr>${q.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
                    <tbody>${q.rows.slice(0, 10).map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody>
                  </table>
                </div>`
              : `<p class="muted-text">No rows returned.</p>`
          }
        </div>
      </details>
    `
    )
    .join("");

  const answerHtml = data.ok
    ? renderMarkdown(data.answer)
    : `<p style="color:var(--rose);"><strong>Error:</strong> ${esc(data.error)}</p>`;

  el.innerHTML = `
    ${tracesHtml}
    <div class="msg-bubble">${answerHtml}</div>
    ${
      data.ok
        ? `<div class="msg-meta">
            <span>${esc(data.model || "Gemini")}</span>
            <span>·</span>
            <button class="link-btn copy-answer-btn" type="button">Copy answer</button>
          </div>`
        : ""
    }
  `;

  el.querySelectorAll(".open-in-sql").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("#sqlEditor").value = btn.dataset.sql;
      switchView("sql");
      runSqlConsole();
    });
  });

  el.querySelector(".copy-answer-btn")?.addEventListener("click", () => {
    navigator.clipboard.writeText(data.answer || "");
    toast("Answer copied to clipboard");
  });

  $("#chatMessages").appendChild(el);
  $("#chatMessages").scrollTop = $("#chatMessages").scrollHeight;
}

async function sendChatMessage(text) {
  const question = (text || "").trim();
  if (!question || state.chat.sending) return;

  switchView("chat");
  state.chat.sending = true;
  $("#chatSendBtn").disabled = true;
  $("#chatInput").value = "";
  $("#chatInput").style.height = "auto";

  appendUserMessage(question);
  state.chat.messages.push({ role: "user", text: question });
  saveChatHistory(question);
  appendThinkingMessage();

  try {
    const data = await apiPost("/api/chat", {
      question,
      session_id: state.chat.sessionId,
    });
    if (data.session_id) state.chat.sessionId = data.session_id;
    state.chat.messages.push({ role: "assistant", text: data.answer || data.error, queries: data.queries || [] });
    appendAssistantMessage(data);
  } catch (err) {
    appendAssistantMessage({ ok: false, error: "Could not reach the backend server." });
  } finally {
    state.chat.sending = false;
    $("#chatSendBtn").disabled = false;
    $("#chatInput").focus();
  }
}

async function clearChat() {
  if (state.chat.sessionId) {
    apiPost("/api/chat/reset", { session_id: state.chat.sessionId }).catch(() => {});
  }
  state.chat.sessionId = null;
  state.chat.messages = [];
  $("#chatMessages").innerHTML = "";
  const empty = document.createElement("div");
  empty.className = "chat-empty";
  empty.id = "chatEmptyState";
  empty.innerHTML = `
    <div class="chat-empty-icon">✦</div>
    <h3>Ask anything about your store database</h3>
    <p>I inspect the SQLite schema, write safe read-only <code>SELECT</code> queries, and explain every number directly from your data.</p>
    <div class="prompt-grid" id="suggestedPrompts"></div>
  `;
  $("#chatMessages").appendChild(empty);
  renderPromptLists();
  toast("Started a new conversation");
}

function exportChatMarkdown() {
  if (!state.chat.messages.length) {
    toast("No messages to export yet");
    return;
  }
  const lines = ["# AI Data Agent Chat Transcript\n"];
  state.chat.messages.forEach((m) => {
    if (m.role === "user") {
      lines.push(`## You\n\n${m.text}\n`);
    } else {
      lines.push(`## AI Analyst\n`);
      (m.queries || []).forEach((q) => {
        lines.push("```sql\n" + q.query + "\n```\n");
      });
      lines.push(`${m.text}\n`);
    }
  });
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "ai-data-agent-chat.md";
  a.click();
  URL.revokeObjectURL(url);
}

/* SQL Console */
function renderSqlTemplates() {
  $("#sqlTemplatesList").innerHTML = SQL_TEMPLATES.map(
    (t, i) => `<button class="quick-btn" data-idx="${i}" type="button">${esc(t.label)}</button>`
  ).join("");
  $$("#sqlTemplatesList .quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("#sqlEditor").value = SQL_TEMPLATES[Number(btn.dataset.idx)].sql;
      runSqlConsole();
    });
  });
  renderSqlHistory();
}

function saveSqlHistory(sql) {
  let hist = loadLocal("aida_sql_history", []);
  hist = [sql, ...hist.filter((x) => x !== sql)].slice(0, 6);
  saveLocal("aida_sql_history", hist);
  renderSqlHistory();
}

function renderSqlHistory() {
  const hist = loadLocal("aida_sql_history", []);
  const el = $("#sqlHistoryList");
  if (!hist.length) {
    el.innerHTML = `<p class="muted-text">Executed queries are saved locally.</p>`;
    return;
  }
  el.innerHTML = hist
    .map(
      (sql) =>
        `<button class="quick-btn mono" title="${esc(sql)}" type="button">${esc(sql.replace(/\s+/g, " ").slice(0, 56))}${sql.length > 56 ? "…" : ""}</button>`
    )
    .join("");
  el.querySelectorAll(".quick-btn").forEach((btn, idx) => {
    btn.addEventListener("click", () => {
      $("#sqlEditor").value = hist[idx];
    });
  });
}

async function runSqlConsole() {
  const query = $("#sqlEditor").value.trim();
  if (!query) return;

  $("#sqlErrorBanner").classList.add("hidden");
  $("#sqlMetaText").textContent = "Running…";

  try {
    const data = await apiPost("/api/sql", { query });
    if (!data.ok) {
      $("#sqlErrorBanner").textContent = data.error;
      $("#sqlErrorBanner").classList.remove("hidden");
      $("#sqlMetaText").textContent = "Query failed";
      $("#exportSqlCsvBtn").disabled = true;
      state.sql.lastResult = null;
      return;
    }

    state.sql.lastResult = data;
    saveSqlHistory(query);
    $("#sqlMetaText").textContent = `${data.row_count}${data.truncated ? "+" : ""} row${data.row_count === 1 ? "" : "s"} · ${data.elapsed_ms} ms`;
    $("#exportSqlCsvBtn").disabled = !data.rows.length;

    const thead = $("#sqlResultsTable thead");
    const tbody = $("#sqlResultsTable tbody");
    thead.innerHTML = `<tr>${data.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>`;
    if (!data.rows.length) {
      tbody.innerHTML = `<tr><td colspan="${Math.max(1, data.columns.length)}" class="empty-cell">Query returned 0 rows.</td></tr>`;
    } else {
      tbody.innerHTML = data.rows
        .map((row) => `<tr>${row.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`)
        .join("");
    }
  } catch {
    $("#sqlErrorBanner").textContent = "Network error executing query.";
    $("#sqlErrorBanner").classList.remove("hidden");
    $("#sqlMetaText").textContent = "Error";
  }
}

/* Init Events */
function bindEvents() {
  // Nav
  $$(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Mobile sidebar
  $("#mobileMenuBtn").addEventListener("click", () => {
    $("#sidebar").classList.add("open");
    $("#sidebarBackdrop").classList.add("open");
  });
  $("#sidebarBackdrop").addEventListener("click", () => {
    $("#sidebar").classList.remove("open");
    $("#sidebarBackdrop").classList.remove("open");
  });

  // Theme
  $("#themeToggle").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  // Dashboard filters
  $$(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.days = btn.dataset.days;
      loadDashboard();
    });
  });

  $("#excludeNonRevenueToggle").addEventListener("change", (e) => {
    state.excludeNonRevenue = e.target.checked;
    loadDashboard();
  });

  $("#refreshDashboardBtn").addEventListener("click", () => {
    loadDashboard();
    loadStatus();
    toast("Dashboard refreshed");
  });

  $("#askFromDashboardBtn").addEventListener("click", () => switchView("chat"));

  $("#viewAllOrdersBtn").addEventListener("click", async () => {
    state.explorer.table = "orders";
    state.explorer.search = "";
    state.explorer.filterVal = "";
    state.explorer.page = 1;
    switchView("database");
    if (!state.schema) await loadSchema();
    renderTablePills();
    await loadTableData();
  });

  $$("[data-ask]").forEach((btn) => {
    btn.addEventListener("click", () => sendChatMessage(btn.dataset.ask));
  });

  // Global search
  const debouncedGlobal = debounce((v) => runGlobalSearch(v), 200);
  $("#globalSearchInput").addEventListener("input", (e) => debouncedGlobal(e.target.value));
  $("#globalSearchInput").addEventListener("focus", (e) => {
    if (e.target.value.trim()) runGlobalSearch(e.target.value);
  });
  document.addEventListener("click", (e) => {
    if (!$("#globalSearchWrap").contains(e.target)) {
      $("#globalSearchResults").classList.add("hidden");
    }
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
      e.preventDefault();
      $("#globalSearchInput").focus();
    }
    if (e.key === "Escape") {
      $("#globalSearchResults").classList.add("hidden");
    }
  });

  // Chat form
  $("#chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    sendChatMessage($("#chatInput").value);
  });
  $("#chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage($("#chatInput").value);
    }
  });
  $("#chatInput").addEventListener("input", (e) => {
    e.target.style.height = "auto";
    e.target.style.height = Math.min(e.target.scrollHeight, 140) + "px";
  });
  $("#clearChatBtn").addEventListener("click", clearChat);
  $("#exportChatBtn").addEventListener("click", exportChatMarkdown);

  // Database explorer
  const debouncedTableSearch = debounce((v) => {
    state.explorer.search = v;
    state.explorer.page = 1;
    loadTableData();
  }, 200);
  $("#tableSearchInput").addEventListener("input", (e) => debouncedTableSearch(e.target.value));
  $("#tableFilterSelect").addEventListener("change", (e) => {
    state.explorer.filterVal = e.target.value;
    state.explorer.page = 1;
    loadTableData();
  });
  $("#tablePageSize").addEventListener("change", (e) => {
    state.explorer.pageSize = Number(e.target.value);
    state.explorer.page = 1;
    loadTableData();
  });
  $("#prevPageBtn").addEventListener("click", () => {
    if (state.explorer.page > 1) {
      state.explorer.page--;
      loadTableData();
    }
  });
  $("#nextPageBtn").addEventListener("click", () => {
    if (state.explorer.lastData && state.explorer.page < state.explorer.lastData.total_pages) {
      state.explorer.page++;
      loadTableData();
    }
  });
  $("#toggleSchemaBtn").addEventListener("click", () => {
    $("#schemaDrawer").classList.toggle("hidden");
  });
  $("#closeSchemaBtn").addEventListener("click", () => {
    $("#schemaDrawer").classList.add("hidden");
  });
  $("#exportTableCsvBtn").addEventListener("click", () => {
    const d = state.explorer.lastData;
    if (!d || !d.rows.length) return toast("Nothing to export");
    downloadCsv(`${d.table}.csv`, d.columns, d.rows);
    toast(`Exported ${d.table}.csv`);
  });
  $("#askAboutTableBtn").addEventListener("click", () => {
    sendChatMessage(`Give me a quick summary of the ${state.explorer.table} table.`);
  });

  // SQL console
  $("#runSqlBtn").addEventListener("click", runSqlConsole);
  $("#sqlEditor").addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      runSqlConsole();
    }
  });
  $("#copySqlBtn").addEventListener("click", () => {
    navigator.clipboard.writeText($("#sqlEditor").value);
    toast("SQL copied");
  });
  $("#exportSqlCsvBtn").addEventListener("click", () => {
    const r = state.sql.lastResult;
    if (!r || !r.rows.length) return;
    downloadCsv("query-results.csv", r.columns, r.rows);
    toast("Exported query-results.csv");
  });
}

/* Boot */
(function init() {
  applyTheme(loadLocal("aida_theme", "light"));
  bindEvents();
  renderPromptLists();
  renderSqlTemplates();

  const initialHash = (location.hash || "#dashboard").slice(1);
  switchView(initialHash, false);

  loadStatus();
  loadDashboard();
})();
