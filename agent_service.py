import os
import threading
import uuid
from pathlib import Path

from config import MODEL, SYSTEM_PROMPT
from tools import TOOLS, execute_query_structured

BASE_DIR = Path(__file__).resolve().parent


def _load_env_file():
    """Loads .env using python-dotenv if available, otherwise a minimal stdlib parser."""
    env_path = BASE_DIR / ".env"
    try:
        from dotenv import load_dotenv

        load_dotenv(env_path)
        return
    except ImportError:
        pass

    if not env_path.exists():
        return

    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_env_file()

try:
    from google import genai
    from google.genai import types

    GENAI_AVAILABLE = True
    GENAI_IMPORT_ERROR = None
except ImportError as exc:
    genai = None
    types = None
    GENAI_AVAILABLE = False
    GENAI_IMPORT_ERROR = str(exc)


class AgentService:
    """Thread-safe Gemini data analyst service with per-session conversation memory."""

    def __init__(self, max_sessions: int = 50, max_tool_rounds: int = 8):
        self._lock = threading.Lock()
        self._sessions: dict[str, list] = {}
        self._max_sessions = max_sessions
        self._max_tool_rounds = max_tool_rounds
        self._client = None
        self._init_error = None

    def _get_api_key(self) -> str | None:
        _load_env_file()
        key = os.getenv("GEMINI_API_KEY", "").strip()
        if not key or key == "your_gemini_api_key_here":
            return None
        return key

    def get_status(self) -> dict:
        has_key = self._get_api_key() is not None
        ready = GENAI_AVAILABLE and has_key
        reason = None
        if not GENAI_AVAILABLE:
            reason = (
                "google-genai package is not installed in this Python environment. "
                "Run the app using your virtual environment (env\\Scripts\\python.exe app.py) "
                "or run: pip install -r requirements.txt"
            )
        elif not has_key:
            reason = (
                "GEMINI_API_KEY is not configured in .env. "
                "Copy .env.example to .env and add your Gemini API key."
            )
        return {
            "ready": ready,
            "sdk_installed": GENAI_AVAILABLE,
            "api_key_configured": has_key,
            "model": MODEL,
            "reason": reason,
        }

    def _ensure_client(self):
        if not GENAI_AVAILABLE:
            raise RuntimeError(self.get_status()["reason"])
        api_key = self._get_api_key()
        if not api_key:
            raise RuntimeError(self.get_status()["reason"])
        if self._client is None:
            self._client = genai.Client(api_key=api_key)
        return self._client

    def clear_session(self, session_id: str | None):
        if not session_id:
            return
        with self._lock:
            self._sessions.pop(session_id, None)

    def ask(self, question: str, session_id: str | None = None) -> dict:
        question = (question or "").strip()
        if not question:
            return {"ok": False, "error": "Question cannot be empty."}

        client = self._ensure_client()
        if not session_id:
            session_id = str(uuid.uuid4())

        with self._lock:
            if session_id not in self._sessions and len(self._sessions) >= self._max_sessions:
                oldest_key = next(iter(self._sessions))
                self._sessions.pop(oldest_key, None)
            contents = list(self._sessions.get(session_id, []))

        contents.append(
            types.Content(role="user", parts=[types.Part.from_text(text=question)])
        )

        queries_trace = []
        answer_text = ""

        for _ in range(self._max_tool_rounds):
            response = client.models.generate_content(
                model=MODEL,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=SYSTEM_PROMPT,
                    tools=TOOLS,
                    temperature=0,
                    automatic_function_calling=types.AutomaticFunctionCallingConfig(
                        disable=True
                    ),
                ),
            )

            candidate_content = response.candidates[0].content
            contents.append(candidate_content)

            if response.function_calls:
                tool_results = []
                for call in response.function_calls:
                    query = (call.args or {}).get("query", "")
                    structured = execute_query_structured(query, limit=50)
                    if not structured["ok"]:
                        result_text = structured["error"]
                    elif not structured["rows"]:
                        result_text = "No rows returned."
                    else:
                        result_text = "".join(f"{tuple(r)}\n" for r in structured["rows"])

                    queries_trace.append(
                        {
                            "query": query,
                            "ok": structured["ok"],
                            "error": structured["error"],
                            "columns": structured["columns"],
                            "rows": structured["rows"][:25],
                            "row_count": structured["row_count"],
                            "truncated": structured["truncated"],
                            "elapsed_ms": structured["elapsed_ms"],
                        }
                    )

                    tool_results.append(
                        types.Part.from_function_response(
                            name=call.name,
                            response={"result": result_text},
                        )
                    )

                contents.append(types.Content(role="user", parts=tool_results))
            else:
                answer_text = response.text or "No response generated."
                break
        else:
            answer_text = (
                "Reached the maximum number of query steps for this question. "
                "Try asking a narrower question."
            )

        with self._lock:
            self._sessions[session_id] = contents

        return {
            "ok": True,
            "session_id": session_id,
            "model": MODEL,
            "answer": answer_text,
            "queries": queries_trace,
        }


agent_service = AgentService()
