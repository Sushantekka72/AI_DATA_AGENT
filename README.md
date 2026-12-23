# AI Data Agent

A terminal-based AI data analyst for an online store, powered by **Google Gemini** (`google-genai`) and **SQLite**. Ask questions about customers, products, orders, and revenue in plain English — the agent inspects the database schema, writes and executes read-only SQL `SELECT` queries, and presents concise answers in the terminal with **Rich**.

## Features

- **Natural Language to SQL**: Translates store analytics questions into SQLite `SELECT` queries using Gemini function calling (`run_query`).
- **Schema-Aware**: Instructed to inspect table definitions (`SELECT sql FROM sqlite_master WHERE type = 'table'`) before querying instead of guessing column names.
- **Self-Correcting Queries**: If a SQL query returns an error, the agent reads the error, fixes the query, and retries.
- **Read-Only Safety**: `tools.py` opens `store.db` in read-only mode (`mode=ro`), allows only `SELECT` statements, and caps fetched results at 50 rows.
- **Conversation Memory**: Maintains session context across follow-up questions until you type `exit`.
- **Clean Terminal UI**: Uses `rich` to display a thinking spinner, syntax-highlighted SQL panels, and Markdown-formatted answers.
- **Secret Protection**: Loads `GEMINI_API_KEY` from a local `.env` file excluded from Git via `.gitignore`.

## Project Structure

```text
AI_DATA_AGENT/
├── agent.py           # Main CLI loop, Gemini client setup, and tool-calling agent logic
├── tools.py           # Read-only SQLite query runner exposed to Gemini as a tool
├── style.py           # Rich terminal styling (spinner, SQL panel, answer panel)
├── setup_db.py        # Creates and seeds store.db with deterministic sample store data
├── store.db           # Sample SQLite database (synthetic data)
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

Start the interactive data analyst:

```bash
python agent.py
```

Type your question at the `You:` prompt, or type `exit` to quit.

### Example Questions

- `Which are the top 5 best-selling products by revenue?`
- `How many orders were cancelled or returned?`
- `Who are the repeat customers who haven't ordered in the last 45 days?`
- `What is the total revenue by product category?`
- `Which city has the most customers?`

## Configuration

- **Model**: Configured via `MODEL` in `agent.py` (currently `"gemini-3.5-flash-lite"`).
- **Database path**: Configured via `DB_FILE` in `tools.py` and `setup_db.py` (currently `"store.db"`).
- **Environment variables**: Stored in `.env` (`GEMINI_API_KEY`).

## Security Notes

- **Never commit `.env`** or share real API keys in source code or public repositories.
- `.gitignore` excludes `.env`, `.env.*` (while keeping `.env.example`), `env/`, and `__pycache__/`.
- The agent's SQL tool enforces read-only database access (`file:store.db?mode=ro`) and rejects queries that do not start with `SELECT`.
