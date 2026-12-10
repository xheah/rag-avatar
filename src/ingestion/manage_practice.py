"""Operator-only maintenance of the configured practice SQLite database."""

import argparse
from getpass import getpass
import re

from src.practice_store import delete_by_browser_id, purge_expired


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("delete", "purge"))
    args = parser.parse_args()
    if args.operation == "purge":
        print(f"Expired practice sessions removed: {purge_expired()}")
        return
    browser_id = getpass("Consented browser session ID: ").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,96}", browser_id):
        parser.error("Provide a valid browser session ID from the private pilot register.")
    if not delete_by_browser_id(browser_id):
        parser.error("No unique matching session. Nothing was deleted.")
    print("Practice session and associated records deleted.")


if __name__ == "__main__":
    main()
