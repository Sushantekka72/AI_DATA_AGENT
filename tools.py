import re
import sqlite3
import time
from config import DB_FILE

DISALLOWED_SQL_RE = re.compile(
    r"\b(insert|update|delete|drop|alter|create|replace|attach|detach|vacuum|reindex|pragma)\b",
    re.IGNORECASE,
)


def connect():
    return sqlite3.connect(f"file:{DB_FILE}?mode=ro", uri=True)


def validate_select_query(query: str) -> str | None:
    """Validates that a query is a single read-only SELECT (or WITH ... SELECT) statement."""
    if not query or not query.strip():
        return "Query cannot be empty."

    cleaned = query.strip()
    # Allow a single optional trailing semicolon
    if cleaned.endswith(";"):
        cleaned = cleaned[:-1].strip()

    # Strip string literals and comments before checking for semicolons/keywords
    stripped_comments = re.sub(r"--[^\n]*", " ", cleaned)
    stripped_comments = re.sub(r"/\*.*?\*/", " ", stripped_comments, flags=re.DOTALL)
    no_literals = re.sub(r"'(?:''|[^'])*'", "''", stripped_comments)
    no_literals = re.sub(r'"(?:\"\"|[^"])*"', '""', no_literals)

    if ";" in no_literals:
        return "Error: only a single SQL statement is allowed."

    lowered = no_literals.strip().lower()
    if not (lowered.startswith("select") or lowered.startswith("with")):
        return "Error: only SELECT queries are allowed."

    if DISALLOWED_SQL_RE.search(no_literals):
        return "Error: write, DDL, and PRAGMA statements are not allowed."

    return None


def execute_query_structured(query: str, limit: int = 100) -> dict:
    """Runs a read-only SQLite SELECT query and returns structured columns, rows, and timing."""
    validation_error = validate_select_query(query)
    if validation_error:
        return {
            "ok": False,
            "error": validation_error,
            "columns": [],
            "rows": [],
            "row_count": 0,
            "truncated": False,
            "elapsed_ms": 0.0,
        }

    cleaned = query.strip()
    if cleaned.endswith(";"):
        cleaned = cleaned[:-1].strip()

    start = time.perf_counter()
    conn = connect()
    try:
        cursor = conn.execute(cleaned)
        columns = [desc[0] for desc in cursor.description] if cursor.description else []
        fetched = cursor.fetchmany(limit + 1)
        truncated = len(fetched) > limit
        rows = [list(row) for row in fetched[:limit]]
        elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
        return {
            "ok": True,
            "error": None,
            "columns": columns,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
            "elapsed_ms": elapsed_ms,
        }
    except sqlite3.Error as e:
        elapsed_ms = round((time.perf_counter() - start) * 1000, 2)
        return {
            "ok": False,
            "error": f"Error: {e}",
            "columns": [],
            "rows": [],
            "row_count": 0,
            "truncated": False,
            "elapsed_ms": elapsed_ms,
        }
    finally:
        conn.close()


def run_query(query: str) -> str:
    """Runs a read-only SQLite SELECT query and returns the rows. If the query fails, the error is returned.

    Args:
        query: A single SQLite SELECT query.
    """
    res = execute_query_structured(query, limit=50)
    if not res["ok"]:
        return res["error"]

    if not res["rows"]:
        return "No rows returned."

    text = ""
    for row in res["rows"]:
        text = text + str(tuple(row)) + "\n"
    return text


TOOLS = [run_query]
