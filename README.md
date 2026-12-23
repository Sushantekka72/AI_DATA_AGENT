# AI Data Agent

An AI data analyst for an online store, powered by **Google Gemini** (`google-genai`) and **SQLite** — available both as a sleek **Web Studio Interface** (with Dashboards, Database Search, SQL Console, and AI Chat) and as a **Rich Terminal CLI**.

## Features

### Web Studio (`app.py`)
- **Analytics Dashboard**: Live KPIs (Revenue, AOV, Orders, Active Customers, Units Sold, Cancel/Return Rate), time-range filters (`All Time`, `180d`, `90d`, `30d`), revenue rule toggle (exclude cancelled & returned), interactive SVG charts (Monthly Revenue Trend, Order Status Donut, Revenue by Category, Top Cities), Top 5 Products, At-Risk Repeat Customers, and Recent Orders.
- **AI Analyst Chat**: Multi-turn Gemini chat with live **SQL Query Traces** (inspect exact SQL, execution time, row preview, and jump straight into the SQL Console), Markdown table rendering, quick prompts, recent history, transcript export, and copy-answer button.
- **Database Explorer & Global Search**: Instant search across all tables from the top bar (`/` shortcut), per-table search, contextual dropdown filters (`city`, `category`, `status`), column sorting, pagination, live schema DDL & ER relationship map, and CSV export.
- **Read-Only SQL Console**: Run single `SELECT` or `WITH` queries (`Ctrl+Enter`) with built-in query templates, local query history, timing metadata, error feedback, and CSV export.
- **Zero Extra Dependencies**: Built on Python's standard library (`ThreadingHTTPServer`) and vanilla HTML/CSS/JS with Light & Dark themes — no Node.js or extra web packages required.

### Core Agent & CLI (`agent.py`)
- **Natural Language to SQL**: Translates store analytics questions into SQLite `SELECT` queries using Gemini function calling (`run_query`).
- **Schema-Aware & Self-Correcting**: Inspects table definitions (`SELECT sql FROM sqlite_master WHERE type = 'table'`) before querying and retries on SQL errors.
- **Read-Only Safety**: `tools.py` opens `store.db` in read-only mode (`mode=ro`), validates single-statement `SELECT`/`WITH` queries, and blocks write/DDL/PRAGMA operations.
- **Rich Terminal UI**: Displays a thinking spinner, syntax-highlighted SQL panels, and Markdown-formatted answers.
- **Secret Protection**: Loads `GEMINI_API_KEY` from a local `.env` file excluded from Git via `.gitignore`.

## Project Structure

```text
AI_DATA_AGENT/
├── app.py             # Zero-dependency web server & REST API for the Studio UI
├── agent_service.py   # Thread-safe Gemini agent service with session memory
├── config.py          # Shared model name, DB path, and system prompt
├── agent.py           # Terminal CLI loop using Gemini function calling
├── tools.py           # Read-only SQLite query validator and executor
├── style.py           # Rich terminal styling for the CLI
├── setup_db.py        # Creates and seeds store.db with deterministic sample data
├── store.db           # Sample SQLite database (synthetic data)
├── static/
│   ├── index.html     # Web Studio layout (Dashboard, Chat, Explorer, SQL Console)
│   ├── styles.css     # Responsive design system with Light & Dark themes
│   └── app.js         # Interactive SVG charts, search, chat, and table controller
├── requirements.txt   # Python dependencies
├── .env.example       # Template for required environment variables
├── .gitignore         # Excludes .env, virtual environment (env/), and cache files
└── README.md          # Project documentation
```

> **Note:** Your local `.env` file (containing your API key) and virtual environment (`env/`) are intentionally excluded from version control via `.gitignore`.

## Database Schema

`setup_db.py` creates four tables with synthetic sample data (30 customers, 15 products, and deterministic orders/order items using `random.seed(42)`):

| Table | Columns |
| :--- | :--- |
| `customers` | `id`, `name`, `email`, `city`, `joined_at` |
| `products` | `id`, `name`, `category`, `price` |
| `orders` | `id`, `customer_id`, `created_at`, `status` (`delivered`, `shipped`, `cancelled`, `returned`) |
| `order_items` | `id`, `order_id`, `product_id`, `quantity`, `unit_price` |

## Prerequisites

- **Python 3.10+** (project environment uses Python 3.13)
- A **Google Gemini API key**

## Setup

1. **Clone the repository**

   ```bash
   git clone https://github.com/Sushantekka72/AI_DATA_AGENT.git
   cd AI_DATA_AGENT
   ```

2. **Create and activate a virtual environment**

   On Windows (PowerShell):

   ```powershell
   python -m venv env
   .\env\Scripts\Activate.ps1
   ```

   On macOS/Linux:

   ```bash
   python3 -m venv env
   source env/bin/activate
   ```

3. **Install dependencies**

   ```bash
   pip install -r requirements.txt
   ```

4. **Configure your API key**

   Copy `.env.example` to `.env` and add your Gemini API key:

   ```powershell
   Copy-Item .env.example .env
   ```

   Then edit `.env`:

   ```env
   GEMINI_API_KEY=your_actual_gemini_api_key
   ```

5. **(Optional) Reset or regenerate the sample database**

   `store.db` is already included with synthetic sample data. To recreate and re-seed it from scratch:

   ```bash
   python setup_db.py
   ```

## Usage

### Web Studio (Recommended)

```bash
python app.py
```

Open **http://127.0.0.1:8000** in your browser. You can pass `--port 8080` or `--host 0.0.0.0` if needed.

### Terminal CLI

```bash
python agent.py
```

Type your question at the `You:` prompt, or type `exit` to quit.

## Deployment (Render Backend + Vercel Frontend)

This repository includes ready-to-use deployment configs for splitting the backend and frontend:

### 1. Backend on Render ([render.yaml](render.yaml))
1. Go to [Render Dashboard](https://dashboard.render.com) → **New** → **Blueprint** (or **Web Service**).
2. Connect the GitHub repository `Sushantekka72/AI_DATA_AGENT`.
3. Render automatically reads `render.yaml` (`pip install -r requirements.txt` and `python app.py`, health check at `/health`).
4. Add the environment variable `GEMINI_API_KEY` securely in Render's **Environment** settings (never commit `.env`).
5. Copy your live Render URL (e.g., `https://ai-data-agent-backend.onrender.com`).

### 2. Full-Stack or Frontend on Vercel ([vercel.json](vercel.json))
1. Import `Sushantekka72/AI_DATA_AGENT` into [Vercel](https://vercel.com/new) (Framework Preset: **Other**).
2. Vercel serves `static/index.html` and runs `api/index.py` as a Python Serverless Function for `/api/*` and `/health` (using read-only `store.db`).
3. Add `GEMINI_API_KEY` in Vercel **Settings → Environment Variables** to enable live AI Analyst Chat.
4. *(If hosting the backend on Render instead, point the `/api/(.*)` rewrite in `vercel.json` to your live Render URL.)*

> **Optional CORS restriction:** Set `ALLOWED_ORIGINS` on Render to your Vercel domain (e.g. `https://your-app.vercel.app`) to restrict direct cross-origin requests.

### Example Questions

- `Which are the top 5 best-selling products by revenue?`
- `How many orders were cancelled or returned?`
- `Who are the repeat customers who haven't ordered in the last 45 days?`
- `What is the total revenue by product category?`
- `Which city has the most customers?`

## Configuration

- **Model**: Configured via `MODEL` in `config.py` (currently `"gemini-3.5-flash-lite"`).
- **Database path**: Configured via `DB_FILE` in `config.py` (currently `store.db` in the project directory).
- **Environment variables**: Stored in `.env` (`GEMINI_API_KEY`).

## Security Notes

- **Never commit `.env`** or share real API keys in source code or public repositories.
- `.env` values are never returned by any backend API endpoint — the UI only checks whether a key is configured.
- All SQL execution opens `store.db` in read-only mode (`mode=ro`) and rejects non-`SELECT`/multi-statement/write/DDL/`PRAGMA` queries.
- All dashboard, table-browsing, and search endpoints use allow-listed tables/columns and parameterized SQLite queries.
