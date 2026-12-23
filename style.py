# Only styling: colors and boxes in the terminal. No agent logic here.
from rich.console import Console
from rich.markdown import Markdown
from rich.panel import Panel
from rich.syntax import Syntax

console = Console()
thinking_status = None


def start_thinking():
    global thinking_status
    thinking_status = console.status("Thinking...")
    thinking_status.start()


def stop_thinking():
    thinking_status.stop()


def show_query(query):
    console.print(Panel(Syntax(query, "sql", word_wrap=True), title="Running query", title_align="left", border_style="cyan"))


def show_answer(answer):
    console.print(Panel(Markdown(answer), title="Answer", title_align="left", border_style="green"))