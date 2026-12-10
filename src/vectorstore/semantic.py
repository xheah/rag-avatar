"""Optional local inference in a subprocess, isolated from the web worker."""

import atexit
import json
import os
from pathlib import Path
import select
import subprocess
import sys
from threading import Lock

MODEL = Path(__file__).resolve().parents[2] / "models" / "finetuned-minilm-sales-tutor"
WORKER = Path(__file__).with_name("semantic_worker.py")
_lock = Lock()
_worker = None
_failure = None
WORKER_ENV = ("PATH", "HOME", "LANG", "LC_ALL", "LD_LIBRARY_PATH", "TUTOR_SEMANTIC_THREADS")


def stop_worker():
    global _worker
    if _worker is not None:
        if _worker.poll() is None:
            _worker.kill()
        _worker.wait()
        _worker.stdin.close()
        _worker.stdout.close()
        _worker = None


atexit.register(stop_worker)


def semantic_ranking(query, limit):
    global _worker, _failure
    with _lock:
        if _failure:
            raise RuntimeError(_failure)
        try:
            if _worker is None:
                python = os.getenv("TUTOR_SEMANTIC_PYTHON", sys.executable)
                model = os.getenv("EMBEDDING_MODEL_PATH", str(MODEL))
                _worker = subprocess.Popen(
                    [python, "-u", str(WORKER), model],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                    env={key: os.environ[key] for key in WORKER_ENV if key in os.environ} | {"HF_HUB_OFFLINE": "1"},
                )
            _worker.stdin.write(json.dumps([query, limit]) + "\n")
            _worker.stdin.flush()
            if not select.select([_worker.stdout], [], [], 20)[0]:
                raise TimeoutError("semantic worker timeout")
            result = json.loads(_worker.stdout.readline())
            if not isinstance(result, list):
                raise ValueError("semantic worker returned an error")
            return result
        except (OSError, ValueError, TimeoutError) as error:
            stop_worker()
            _failure = ("Semantic inference failed. Check TUTOR_SEMANTIC_PYTHON and EMBEDDING_MODEL_PATH, "
                        "then restart the application.")
            raise RuntimeError(_failure) from error
