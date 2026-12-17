import asyncio
from io import BytesIO
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
import wave
import base64

WORKSPACE = Path(__file__).resolve().parent.parent
CARTESIA_SETTINGS = {
    "CARTESIA_API_KEY", "CARTESIA_VERSION", "CARTESIA_MODEL",
    "CARTESIA_VOICE_ID", "CARTESIA_MANDARIN_VOICE_ID",
}

def run_with_vault():
    cli = shutil.which("pass-cli") or str(Path.home() / ".local/bin/pass-cli")
    source = WORKSPACE / ".env.pass"
    if not source.is_file() or not Path(cli).is_file():
        raise SystemExit("Proton Pass or the workspace .env.pass is unavailable.")
    lines = [
        line for line in source.read_text().splitlines()
        if line.partition("=")[0].strip().removeprefix("export ") in CARTESIA_SETTINGS
    ]
    with tempfile.TemporaryDirectory(prefix="cartesia-audition-") as directory:
        settings = Path(directory) / "cartesia.env"
        settings.write_text("\n".join(lines) + "\n")
        return subprocess.run(
            [cli, "run", "--env-file", str(settings), "--",
             sys.executable, str(Path(__file__).resolve()), "--generate"],
            cwd=WORKSPACE,
            check=False,
        ).returncode

SAMPLES = (
    ("01-english-buyer-objection", "en", "Your quote is 15% higher. What would justify paying the difference?"),
    ("02-mandarin-coaching", "zh", "你可以先问客户最想解决什么问题，再用一个具体数字说明你的方案能带来什么价值。"),
    ("03-mixed-language-roleplay", "zh", "如果要接入你们的 API，我得先确认上线成本。你们预计多久能看到 ROI？"),
)

async def main():
    if not os.getenv("CARTESIA_API_KEY"):
        raise SystemExit("Cartesia key unavailable in the speech process.")
    sys.path.insert(0, str(WORKSPACE))
    from src.speech import speak

    os.environ["TUTOR_AUDIO_ENCODING"] = "pcm_s16le"
    target = WORKSPACE / "speech-audition" / "cartesia"
    failures = 0
    for name, language, line in SAMPLES:
        path = target / f"{name}.wav"
        if path.is_file():
            print(f"{name}: already generated")
            continue
        queue = asyncio.Queue()
        queue.put_nowait(line)
        queue.put_nowait(None)
        frames = bytearray()
        sample_rate = None
        metrics = {}

        async def emit(event):
            nonlocal sample_rate
            if event["type"] == "audio_chunk":
                sample_rate = event["sample_rate"]
                frames.extend(base64.b64decode(event["content"], validate=True))

        await speak(queue, emit, metrics, language=language)
        if not frames or not sample_rate or len(frames) % 2 or metrics.get("tts_fallback"):
            print(f"{name}: no complete audio ({metrics.get('tts_fallback', 'invalid PCM')})", flush=True)
            failures += 1
            if not frames:
                break
            continue
        output = BytesIO()
        with wave.open(output, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(sample_rate)
            wav.writeframes(frames)
        target.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as file:
            file.write(output.getvalue())
        print(f"{name}: {len(frames) / sample_rate / 2:.2f} seconds, {sample_rate} Hz, {metrics['tts_model']}", flush=True)
    return failures

if __name__ == "__main__":
    if not os.getenv("CARTESIA_API_KEY") and "--generate" not in sys.argv:
        raise SystemExit(run_with_vault())
    raise SystemExit(asyncio.run(main()))
