import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app import AppHandler  # noqa: E402


class handler(AppHandler):
    """Vercel Python Serverless Function entrypoint delegating to AppHandler."""
    pass
