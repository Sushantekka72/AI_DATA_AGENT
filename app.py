import argparse
import json
import mimetypes
import os
import sqlite3
from datetime import datetime, timedelta
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from agent_service import agent_service
from config import BASE_DIR, DB_FILE
from tools import connect as connect_ro, execute_query_structured

STATIC_DIR = BASE_DIR / "static"

ALLOWED_TABLES = ("customers", "products", "orders", "order_items")
FILTERABLE_COLUMNS = {
    "customers": "city",
    "products": "category",
    "orders": "status",
}
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"


def get_table_meta(conn: sqlite3.Connection) -> dict:
    """Returns schema DDL, columns, foreign keys, and row counts for all tables."""
    ddl_rows = dict(
        conn.execute(
            "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()
    )
    meta = {}
    for table in ALLOWED_TABLES:
        if table not in ddl_rows:
            continue
        cols = [
            {
                "name": row[1],
                "type": row[2],
                "notnull": bool(row[3]),
                "default": row[4],
                "pk": bool(row[5]),
            }
            for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
        ]
        fks = [
            {
                "from": row[3],
                "to_table": row[2],
                "to_column": row[4],
            }
            for row in conn.execute(f"PRAGMA foreign_key_list({table})").fetchall()
        ]
        count = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        meta[table] = {
            "name": table,
            "row_count": count,
            "sql": ddl_rows[table],
            "columns": cols,
            "foreign_keys": fks,
            "filter_column": FILTERABLE_COLUMNS.get(table),
        }
    return meta


def get_status_payload() -> dict:
    db_path = Path(DB_FILE)
    db_ok = db_path.exists()
    table_counts = {}
    db_size_kb = 0.0
    if db_ok:
        db_size_kb = round(db_path.stat().st_size / 1024, 1)
        conn = connect_ro()
        try:
            for table in ALLOWED_TABLES:
                try:
                    table_counts[table] = conn.execute(
                        f"SELECT COUNT(*) FROM {table}"
                    ).fetchone()[0]
                except sqlite3.Error:
                    table_counts[table] = 0
        finally:
            conn.close()

    return {
        "ok": True,
        "database": {
            "exists": db_ok,
            "name": db_path.name,
            "mode": "read-only",
            "size_kb": db_size_kb,
            "table_counts": table_counts,
            "total_records": sum(table_counts.values()),
        },
        "agent": agent_service.get_status(),
    }


def get_dashboard_payload(days_param: str, exclude_non_revenue: bool) -> dict:
    conn = connect_ro()
    try:
        where_clauses = []
        params: list = []

        valid_days = {"30": 30, "90": 90, "180": 180}
        cutoff_str = None
        if days_param in valid_days:
            cutoff = datetime.now() - timedelta(days=valid_days[days_param])
            cutoff_str = cutoff.strftime(DATE_FORMAT)
            where_clauses.append("o.created_at >= ?")
            params.append(cutoff_str)

        order_where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

        rev_clauses = list(where_clauses)
        rev_params = list(params)
        if exclude_non_revenue:
            rev_clauses.append("o.status NOT IN ('cancelled', 'returned')")
        rev_where_sql = f"WHERE {' AND '.join(rev_clauses)}" if rev_clauses else ""

        total_customers = conn.execute("SELECT COUNT(*) FROM customers").fetchone()[0]
        total_products = conn.execute("SELECT COUNT(*) FROM products").fetchone()[0]

        status_rows = conn.execute(
            f"SELECT o.status, COUNT(*) FROM orders o {order_where_sql} GROUP BY o.status",
            params,
        ).fetchall()
        status_counts = {
            "delivered": 0,
            "shipped": 0,
            "cancelled": 0,
            "returned": 0,
        }
        for status, count in status_rows:
            status_counts[status] = count
        total_orders = sum(status_counts.values())

        rev_summary = conn.execute(
            f"""
            SELECT
                COALESCE(SUM(oi.quantity * oi.unit_price), 0),
                COALESCE(SUM(oi.quantity), 0),
                COUNT(DISTINCT o.id),
                COUNT(DISTINCT o.customer_id)
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            {rev_where_sql}
            """,
            rev_params,
        ).fetchone()
        total_revenue, units_sold, revenue_orders, active_customers = rev_summary
        avg_order_value = round(total_revenue / revenue_orders, 2) if revenue_orders else 0
        non_fulfilled = status_counts.get("cancelled", 0) + status_counts.get("returned", 0)
        cancel_return_rate = (
            round((non_fulfilled / total_orders) * 100, 1) if total_orders else 0.0
        )

        # Monthly revenue & order trend
        monthly_rows = conn.execute(
            f"""
            SELECT
                strftime('%Y-%m', o.created_at) AS month,
                COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS revenue,
                COUNT(DISTINCT o.id) AS orders
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            {rev_where_sql}
            GROUP BY month
            ORDER BY month ASC
            """,
            rev_params,
        ).fetchall()
        monthly_trend = [
            {"month": r[0], "revenue": r[1], "orders": r[2]} for r in monthly_rows
        ]

        # Revenue by category
        cat_rows = conn.execute(
            f"""
            SELECT
                p.category,
                COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS revenue,
                COALESCE(SUM(oi.quantity), 0) AS units,
                COUNT(DISTINCT o.id) AS orders
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            JOIN products p ON p.id = oi.product_id
            {rev_where_sql}
            GROUP BY p.category
            ORDER BY revenue DESC
            """,
            rev_params,
        ).fetchall()
        revenue_by_category = [
            {
                "category": r[0],
                "revenue": r[1],
                "units": r[2],
                "orders": r[3],
                "share": round((r[1] / total_revenue) * 100, 1) if total_revenue else 0.0,
            }
            for r in cat_rows
        ]

        # Top cities by revenue
        city_rows = conn.execute(
            f"""
            SELECT
                c.city,
                COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS revenue,
                COUNT(DISTINCT o.id) AS orders,
                COUNT(DISTINCT c.id) AS customers
            FROM orders o
            JOIN customers c ON c.id = o.customer_id
            JOIN order_items oi ON oi.order_id = o.id
            {rev_where_sql}
            GROUP BY c.city
            ORDER BY revenue DESC
            LIMIT 8
            """,
            rev_params,
        ).fetchall()
        top_cities = [
            {"city": r[0], "revenue": r[1], "orders": r[2], "customers": r[3]}
            for r in city_rows
        ]

        # Top 5 products
        top_products_rows = conn.execute(
            f"""
            SELECT
                p.id,
                p.name,
                p.category,
                p.price,
                COALESCE(SUM(oi.quantity), 0) AS units,
                COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS revenue
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            JOIN products p ON p.id = oi.product_id
            {rev_where_sql}
            GROUP BY p.id
            ORDER BY revenue DESC
            LIMIT 5
            """,
            rev_params,
        ).fetchall()
        top_products = [
            {
                "id": r[0],
                "name": r[1],
                "category": r[2],
                "price": r[3],
                "units": r[4],
                "revenue": r[5],
            }
            for r in top_products_rows
        ]

        # At-risk repeat customers (3+ orders total, none in last 45 days)
        at_risk_rows = conn.execute(
            """
            SELECT
                c.id,
                c.name,
                c.city,
                COUNT(DISTINCT o.id) AS order_count,
                MAX(o.created_at) AS last_order_at,
                CAST(julianday('now', 'localtime') - julianday(MAX(o.created_at)) AS INTEGER) AS days_since,
                COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled', 'returned') THEN oi.quantity * oi.unit_price ELSE 0 END), 0) AS lifetime_spend
            FROM customers c
            JOIN orders o ON o.customer_id = c.id
            JOIN order_items oi ON oi.order_id = o.id
            GROUP BY c.id
            HAVING order_count >= 3 AND days_since >= 45
            ORDER BY days_since DESC, lifetime_spend DESC
            LIMIT 6
            """
        ).fetchall()
        at_risk_customers = [
            {
                "id": r[0],
                "name": r[1],
                "city": r[2],
                "order_count": r[3],
                "last_order_at": r[4],
                "days_since": r[5],
                "lifetime_spend": r[6],
            }
            for r in at_risk_rows
        ]

        # Recent orders
        recent_rows = conn.execute(
            f"""
            SELECT
                o.id,
                c.name,
                c.city,
                o.created_at,
                o.status,
                COUNT(oi.id) AS items,
                COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total
            FROM orders o
            JOIN customers c ON c.id = o.customer_id
            LEFT JOIN order_items oi ON oi.order_id = o.id
            {order_where_sql}
            GROUP BY o.id
            ORDER BY o.created_at DESC
            LIMIT 10
            """,
            params,
        ).fetchall()
        recent_orders = [
            {
                "id": r[0],
                "customer_name": r[1],
                "city": r[2],
                "created_at": r[3],
                "status": r[4],
                "items": r[5],
                "total": r[6],
            }
            for r in recent_rows
        ]

        return {
            "ok": True,
            "filters": {
                "days": days_param,
                "exclude_non_revenue": exclude_non_revenue,
                "cutoff": cutoff_str,
            },
            "kpis": {
                "total_revenue": total_revenue,
                "avg_order_value": avg_order_value,
                "total_orders": total_orders,
                "revenue_orders": revenue_orders,
                "active_customers": active_customers,
                "total_customers": total_customers,
                "total_products": total_products,
                "units_sold": units_sold,
                "cancel_return_rate": cancel_return_rate,
            },
            "status_counts": status_counts,
            "monthly_trend": monthly_trend,
            "revenue_by_category": revenue_by_category,
            "top_cities": top_cities,
            "top_products": top_products,
            "at_risk_customers": at_risk_customers,
            "recent_orders": recent_orders,
        }
    finally:
        conn.close()


def get_table_data_payload(
    table: str,
    search: str,
    filter_col: str,
    filter_val: str,
    sort_by: str,
    sort_dir: str,
    page: int,
    page_size: int,
) -> tuple[int, dict]:
    if table not in ALLOWED_TABLES:
        return HTTPStatus.NOT_FOUND, {"ok": False, "error": f"Unknown table: {table}"}

    conn = connect_ro()
    try:
        cols_info = conn.execute(f"PRAGMA table_info({table})").fetchall()
        col_names = [row[1] for row in cols_info]

        where_parts = []
        params: list = []

        if search:
            like = f"%{search}%"
            or_exprs = [f"CAST({col} AS TEXT) LIKE ?" for col in col_names]
            where_parts.append(f"({' OR '.join(or_exprs)})")
            params.extend([like] * len(col_names))

        allowed_filter = FILTERABLE_COLUMNS.get(table)
        if filter_col and filter_val and filter_col == allowed_filter and filter_col in col_names:
            where_parts.append(f"{filter_col} = ?")
            params.append(filter_val)

        where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""

        order_col = sort_by if sort_by in col_names else col_names[0]
        direction = "DESC" if sort_dir.lower() == "desc" else "ASC"

        page = max(1, page)
        page_size = min(100, max(5, page_size))
        offset = (page - 1) * page_size

        total_rows = conn.execute(
            f"SELECT COUNT(*) FROM {table} {where_sql}", params
        ).fetchone()[0]

        rows = [
            list(r)
            for r in conn.execute(
                f"SELECT * FROM {table} {where_sql} ORDER BY {order_col} {direction} LIMIT ? OFFSET ?",
                params + [page_size, offset],
            ).fetchall()
        ]

        filter_options = []
        if allowed_filter and allowed_filter in col_names:
            filter_options = [
                r[0]
                for r in conn.execute(
                    f"SELECT DISTINCT {allowed_filter} FROM {table} ORDER BY {allowed_filter} ASC"
                ).fetchall()
            ]

        return HTTPStatus.OK, {
            "ok": True,
            "table": table,
            "columns": col_names,
            "rows": rows,
            "total_rows": total_rows,
            "page": page,
            "page_size": page_size,
            "total_pages": max(1, (total_rows + page_size - 1) // page_size),
            "sort_by": order_col,
            "sort_dir": direction.lower(),
            "filter_column": allowed_filter,
            "filter_options": filter_options,
        }
    finally:
        conn.close()


def get_global_search_payload(query_text: str) -> dict:
    q = (query_text or "").strip()
    if not q:
        return {"ok": True, "query": "", "total_matches": 0, "results": {}}

    like = f"%{q}%"
    conn = connect_ro()
    try:
        customers = [
            dict(zip(["id", "name", "email", "city", "joined_at"], r))
            for r in conn.execute(
                """
                SELECT id, name, email, city, joined_at
                FROM customers
                WHERE name LIKE ? OR email LIKE ? OR city LIKE ? OR CAST(id AS TEXT) = ?
                ORDER BY name ASC
                LIMIT 10
                """,
                (like, like, like, q),
            ).fetchall()
        ]

        products = [
            dict(zip(["id", "name", "category", "price"], r))
            for r in conn.execute(
                """
                SELECT id, name, category, price
                FROM products
                WHERE name LIKE ? OR category LIKE ? OR CAST(id AS TEXT) = ?
                ORDER BY name ASC
                LIMIT 10
                """,
                (like, like, q),
            ).fetchall()
        ]

        orders = [
            dict(zip(["id", "customer_name", "city", "created_at", "status", "total"], r))
            for r in conn.execute(
                """
                SELECT o.id, c.name, c.city, o.created_at, o.status,
                       COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total
                FROM orders o
                JOIN customers c ON c.id = o.customer_id
                LEFT JOIN order_items oi ON oi.order_id = o.id
                WHERE CAST(o.id AS TEXT) LIKE ? OR c.name LIKE ? OR c.city LIKE ? OR o.status LIKE ?
                GROUP BY o.id
                ORDER BY o.created_at DESC
                LIMIT 10
                """,
                (like, like, like, like),
            ).fetchall()
        ]

        order_items = [
            dict(zip(["id", "order_id", "product_name", "quantity", "unit_price"], r))
            for r in conn.execute(
                """
                SELECT oi.id, oi.order_id, p.name, oi.quantity, oi.unit_price
                FROM order_items oi
                JOIN products p ON p.id = oi.product_id
                WHERE p.name LIKE ? OR CAST(oi.order_id AS TEXT) = ? OR CAST(oi.id AS TEXT) = ?
                ORDER BY oi.id DESC
                LIMIT 10
                """,
                (like, q, q),
            ).fetchall()
        ]

        results = {
            "customers": customers,
            "products": products,
            "orders": orders,
            "order_items": order_items,
        }
        total = sum(len(v) for v in results.values())
        return {"ok": True, "query": q, "total_matches": total, "results": results}
    finally:
        conn.close()


class AppHandler(BaseHTTPRequestHandler):
    server_version = "AIDataAgentStudio/1.0"

    def log_message(self, format: str, *args):
        # Keep console logs clean and readable
        print(f"[{self.log_date_time_string()}] {format % args}")

    def _get_cors_origin(self) -> str:
        allowed = os.getenv("ALLOWED_ORIGINS", "*").strip()
        if not allowed or allowed == "*":
            return "*"
        origin = self.headers.get("Origin", "")
        allowed_list = [o.strip().rstrip("/") for o in allowed.split(",") if o.strip()]
        if origin.rstrip("/") in allowed_list:
            return origin
        return allowed_list[0] if allowed_list else "*"

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", self._get_cors_origin())
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self):
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def _send_json(self, payload: dict, status: int = HTTPStatus.OK):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _send_static(self, rel_path: str):
        target = (STATIC_DIR / rel_path).resolve()
        if not str(target).startswith(str(STATIC_DIR.resolve())) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        content_type, _ = mimetypes.guess_type(str(target))
        if not content_type:
            content_type = "application/octet-stream"
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> dict | None:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 1024 * 1024:
            return None
        try:
            raw = self.rfile.read(length).decode("utf-8")
            return json.loads(raw)
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        def q(name: str, default: str = "") -> str:
            values = qs.get(name)
            return values[0] if values else default

        if path in ("/", "/index.html"):
            self._send_static("index.html")
            return

        if path.startswith("/static/"):
            self._send_static(path[len("/static/"):])
            return

        if path == "/favicon.ico":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.end_headers()
            return

        if path in ("/health", "/api/health"):
            self._send_json({"ok": True, "service": "ai-data-agent-backend"})
            return

        if path == "/api/status":
            self._send_json(get_status_payload())
            return

        if path == "/api/dashboard":
            days = q("days", "all")
            exclude = q("exclude_non_revenue", "1") != "0"
            self._send_json(get_dashboard_payload(days, exclude))
            return

        if path == "/api/schema":
            conn = connect_ro()
            try:
                self._send_json({"ok": True, "tables": get_table_meta(conn)})
            finally:
                conn.close()
            return

        if path.startswith("/api/tables/"):
            table = path[len("/api/tables/"):].strip("/")
            try:
                page = int(q("page", "1"))
                page_size = int(q("page_size", "15"))
            except ValueError:
                self._send_json(
                    {"ok": False, "error": "Invalid page or page_size parameter."},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            status, payload = get_table_data_payload(
                table=table,
                search=q("search", "").strip(),
                filter_col=q("filter_col", "").strip(),
                filter_val=q("filter_val", "").strip(),
                sort_by=q("sort_by", "").strip(),
                sort_dir=q("sort_dir", "asc").strip(),
                page=page,
                page_size=page_size,
            )
            self._send_json(payload, status=status)
            return

        if path == "/api/search":
            self._send_json(get_global_search_payload(q("q", "")))
            return

        self._send_json({"ok": False, "error": "Not found"}, status=HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        body = self._read_json_body()
        if body is None:
            self._send_json(
                {"ok": False, "error": "Invalid JSON body."},
                status=HTTPStatus.BAD_REQUEST,
            )
            return

        if path == "/api/sql":
            query = str(body.get("query", ""))
            result = execute_query_structured(query, limit=200)
            status = HTTPStatus.OK if result["ok"] else HTTPStatus.BAD_REQUEST
            self._send_json(result, status=status)
            return

        if path == "/api/chat":
            question = str(body.get("question", "")).strip()
            session_id = body.get("session_id")
            if session_id is not None:
                session_id = str(session_id)
            if not question:
                self._send_json(
                    {"ok": False, "error": "Question cannot be empty."},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            try:
                result = agent_service.ask(question, session_id=session_id)
                self._send_json(result)
            except RuntimeError as exc:
                self._send_json(
                    {"ok": False, "error": str(exc)},
                    status=HTTPStatus.SERVICE_UNAVAILABLE,
                )
            except Exception as exc:
                self._send_json(
                    {"ok": False, "error": f"Agent error: {exc}"},
                    status=HTTPStatus.INTERNAL_SERVER_ERROR,
                )
            return

        if path == "/api/chat/reset":
            session_id = body.get("session_id")
            agent_service.clear_session(str(session_id) if session_id else None)
            self._send_json({"ok": True})
            return

        self._send_json({"ok": False, "error": "Not found"}, status=HTTPStatus.NOT_FOUND)


def main():
    env_port = os.getenv("PORT")
    default_host = "0.0.0.0" if env_port else "127.0.0.1"
    default_port = int(env_port) if env_port else 8000

    parser = argparse.ArgumentParser(description="AI Data Agent Studio Web Interface")
    parser.add_argument("--host", default=default_host, help=f"Host address (default: {default_host})")
    parser.add_argument("--port", type=int, default=default_port, help=f"Port number (default: {default_port})")
    args = parser.parse_args()

    if not Path(DB_FILE).exists():
        print(f"Warning: {DB_FILE} not found. Run 'python setup_db.py' to create sample data.")

    server = ThreadingHTTPServer((args.host, args.port), AppHandler)
    print(f"AI Data Agent Studio running at http://{args.host}:{args.port}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
