from importlib.util import spec_from_file_location, module_from_spec
import json
import math
from pathlib import Path
from random import SystemRandom
import subprocess
import tempfile
import wave

providers = {
    "cartesia": "Cartesia Sonic 3.6",
    "speech-2.8-turbo": "MiniMax Speech 2.8 Turbo",
    "speech-2.8-hd": "MiniMax Speech 2.8 HD",
}
audition = Path(__file__).resolve().parent
spec = spec_from_file_location("minimax_audition", Path(__file__).with_name("minimax.py"))
sample_module = module_from_spec(spec)
spec.loader.exec_module(sample_module)
samples = sample_module.sample_lines()
destination = audition / "blind"

def loudness_matched(source, target):
    with wave.open(str(source), "rb") as wav:
        if wav.getnframes() / wav.getframerate() < 0.4:
            raise ValueError(f"Unexpectedly short clip: {source.name}")
    scan = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-i", str(source), "-af", "loudnorm=print_format=json", "-f", "null", "-"],
        check=True, capture_output=True, text=True,
    )
    stats = json.loads(scan.stderr[scan.stderr.rfind("{"):scan.stderr.rfind("}") + 1])
    integrated, peak = float(stats["input_i"]), float(stats["input_tp"])
    if not all(math.isfinite(level) for level in (integrated, peak)):
        raise ValueError(f"No measurable audio: {source.name}")
    gain = min(-20.0 - integrated, -2.0 - peak)
    subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", str(source), "-af", f"volume={gain:.3f}dB", "-ar", "44100",
         "-ac", "1", "-c:a", "pcm_s16le", "-map_metadata", "-1", str(target)],
        check=True,
    )

def main():
    if destination.is_dir() and len(list(destination.glob("*.wav"))) == 9:
        print("Blind comparison already prepared.")
        return
    expected = [audition / provider / f"{sample}.wav" for sample, _language, _line in samples for provider in providers]
    valid_count = sum(path.is_file() for path in expected)
    if valid_count != len(expected):
        print(f"{valid_count} of {len(expected)} WAVs ready.")
        return
    shuffled = SystemRandom()
    scorecard = ["# Blind voice audition", "", "Score each voice from 1 to 5 for natural delivery and pronunciation. "
                 "For the third line, also score how smoothly it switches between English and Mandarin.", ""]
    key = ["# Provider key", "", "Open after scoring all nine clips.", ""]
    with tempfile.TemporaryDirectory(prefix=".prepare-blind-", dir=audition) as temp:
        pack = Path(temp) / "blind"
        pack.mkdir()
        for sample, _language, line in samples:
            scorecard.extend([f"## {sample.replace('-', ' ')[3:].capitalize()}", "", line, "",
                              "| Clip | Delivery | Pronunciation | Notes |", "| --- | --- | --- | --- |"])
            names = list(providers)
            shuffled.shuffle(names)
            for letter, provider in zip("ABC", names):
                filename = f"{sample[:2]}-{letter}.wav"
                loudness_matched(audition / provider / f"{sample}.wav", pack / filename)
                scorecard.append(f"| [{filename}]({filename}) |  |  |  |")
                key.append(f"- {filename} — {providers[provider]}")
            scorecard.append("")
        (pack / "Scorecard.md").write_text("\n".join(scorecard) + "\n")
        (pack / "Provider key.md").write_text("\n".join(key) + "\n")
        pack.rename(destination)
    print(f"Prepared and verified 9 WAVs in {destination}")

if __name__ == "__main__":
    main()
