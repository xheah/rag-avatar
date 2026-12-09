import asyncio
from contextlib import aclosing
from uuid import uuid4

from src.turns import turn_events


async def main():
    session_id = uuid4().hex
    print("Sales Tutor. Type start practice to begin, or ask Nathan a sales question.")
    while True:
        try:
            query = input("You: ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if query.casefold() in {"exit", "quit"}:
            break
        if not query:
            continue
        async with aclosing(turn_events(query, session_id)) as events:
            async for event in events:
                if event["type"] == "chunk":
                    print(event["content"], end="", flush=True)
                elif event["type"] == "quiz" and event["content"]["phase"] == "feedback":
                    feedback = event["content"]["feedback"]
                    score = feedback["score"]
                    print(f'\n{f"Score {score}%. " if score is not None else ""}Type retry or continue.', end="")
                elif event["type"] == "error":
                    print(event["message"], end="")
        print()


if __name__ == "__main__":
    asyncio.run(main())
