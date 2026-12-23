import os
from dotenv import load_dotenv
from google import genai
from google.genai import types
from tools import TOOLS, run_query
from style import start_thinking, stop_thinking, show_query, show_answer

# Loads GEMINI_API_KEY from your .env file
load_dotenv()

api_key = os.getenv("GEMINI_API_KEY")
if not api_key:
    raise ValueError("GEMINI_API_KEY not found! Check your .env file.")

client = genai.Client(api_key=api_key)

# Free-tier model (you can also use "gemini-3.5-flash-lite")
MODEL = "gemini-3.5-flash-lite"

SYSTEM_PROMPT = """You are a data analyst for an online store.
You answer questions about the store's data by querying its SQLite database.

How to work:
- Before writing a query, look up the table structure with: SELECT sql FROM sqlite_master WHERE type = 'table'. Never guess column names.
- Write the simplest SELECT query that answers the question. Do all filtering, sorting and limiting in SQL.
- Don't calculate extra columns the user didn't ask for.
- Dates are stored in local time (IST). For "now", use datetime('now', 'localtime').
- Order status is one of: delivered, shipped, cancelled, returned.
- Revenue and spending leave out cancelled and returned orders, unless the user says otherwise.
- If a query fails, read the error, fix the query and try again.
- Never make up numbers. Every number must come from a query result.

Answer format:
- Give the direct answer first, in one or two sentences.
- Add a small table only if there is more than one row.
- At most one short note. No long explanations."""


def run_agent(contents):
    while True:
        start_thinking()
        response = client.models.generate_content(
            model=MODEL,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM_PROMPT,
                tools=TOOLS,
                temperature=0,
                # Keep automatic calling off so we can display each query & result
                automatic_function_calling=types.AutomaticFunctionCallingConfig(
                    disable=True
                ),
            ),
        )
        stop_thinking()

        # Save the assistant's response to conversation memory
        contents.append(response.candidates[0].content)

        # If Gemini wants to call run_query()
        if response.function_calls:
            tool_results = []
            for call in response.function_calls:
                query = call.args["query"]
                show_query(query)
                result = run_query(query)
                print("Result: ", result)

                tool_results.append(
                    types.Part.from_function_response(
                        name=call.name,
                        response={"result": result},
                    )
                )

            contents.append(types.Content(role="user", parts=tool_results))
        else:
            show_answer(response.text)
            return


def main():
    contents = []  # conversation memory
    while True:
        question = input("You: ").strip()
        if question.lower() == "exit":
            break
        if not question:
            continue
        contents.append(
            types.Content(role="user", parts=[types.Part.from_text(text=question)])
        )
        run_agent(contents)


if __name__ == "__main__":
    main()