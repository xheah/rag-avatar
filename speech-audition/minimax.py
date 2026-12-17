from getpass import getpass
import json
import sys
import os
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import ast
import io
import wave

def sample_lines():
    # Read the shared audition script as data without executing Cartesia requests.
    module = ast.parse(Path(__file__).with_name("cartesia.py").read_text())
    for node in module.body:
        if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "SAMPLES" for target in node.targets):
            return ast.literal_eval(node.value)
    raise ValueError("Missing audition lines")

def main():
    api_key = os.getenv("MINIMAX_API_KEY")
    if not api_key and sys.stdin.isatty():
        api_key = getpass("MiniMax API key: ").strip()
    if not api_key:
        raise SystemExit("MiniMax API key unavailable in this terminal.")
    # Keep the voice fixed across both MiniMax models and all three lines.
    voice_id = os.getenv("MINIMAX_AUDITION_VOICE_ID", "male-qn-jingying")
    for model in ("speech-2.8-turbo", "speech-2.8-hd"):
        target = Path(__file__).resolve().parent / model
        for name, language, line in sample_lines():
            output = target / f"{name}.wav"
            if output.is_file():
                print(f"{model} {name}: already generated", flush=True)
                continue
            request = Request(
                "https://api.minimax.io/v1/t2a_v2",
                data=json.dumps({
                    "model": model,
                    "text": line,
                    "stream": False,
                    "language_boost": "English" if language == "en" else "Chinese",
                    "output_format": "hex",
                    "voice_setting": {"voice_id": voice_id, "speed": 1, "vol": 1, "pitch": 0},
                    "audio_setting": {"sample_rate": 44100, "format": "wav", "channel": 1},
                }).encode(),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
            )
            try:
                with urlopen(request, timeout=45) as response:
                    result = json.load(response)
            except HTTPError as error:
                raise SystemExit(f"MiniMax returned HTTP {error.code}.") from None
            code = result.get("base_resp", {}).get("status_code")
            if code != 0 or not result.get("data", {}).get("audio"):
                raise SystemExit(f"MiniMax returned synthesis status {code}.")
            contents = bytes.fromhex(result["data"]["audio"])
            with wave.open(io.BytesIO(contents), "rb") as wav:
                seconds = wav.getnframes() / wav.getframerate()
                if seconds <= 0:
                    raise SystemExit("MiniMax returned an empty WAV.")
            target.mkdir(parents=True, exist_ok=True)
            with output.open("xb") as file:
                file.write(contents)
            print(f"{model} {name}: {seconds:.2f} seconds", flush=True)

if __name__ == "__main__":
    main()
