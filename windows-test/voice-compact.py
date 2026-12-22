# Is the accurate model stored in 8 bits the same on a CPU as the full file (which is turned into 8 bits when loaded)?
import csv, io, json, os, subprocess, sys, tarfile, time, urllib.request
import soundfile as sf
from faster_whisper import WhisperModel
from faster_whisper.utils import download_model
full = download_model("Systran/faster-whisper-large-v3", revision="edaa852ec7e145841d8ffdb056a99866b5f0a478")
subprocess.run(["ct2-transformers-converter", "--model", "openai/whisper-large-v3", "--output_dir", "compact", "--copy_files", "tokenizer.json", "preprocessor_config.json", "--quantization", "int8"], check=True)
mb = lambda d: round(sum(os.path.getsize(os.path.join(d, f)) for f in os.listdir(d)) / 1e6)
print("SIZE full", mb(full), "MB compact", mb("compact"), "MB cores", os.cpu_count(), flush=True)
base = "https://huggingface.co/datasets/google/fleurs/resolve/main/data"
clips = []
for code in ("hi_in", "en_us"):
    with tarfile.open(urllib.request.urlretrieve(f"{base}/{code}/audio/dev.tar.gz", "dev.tar.gz")[0], mode="r:gz") as tar:
        k = 0
        for m in tar:
            if not m.name.endswith(".wav"): continue
            a, r = sf.read(io.BytesIO(tar.extractfile(m).read()), dtype="float32")
            if 5 < len(a) / r < 20: clips.append((code, a)); k += 1
            if k == 6: break
res = {}
for name, path, threads in (("full", full, 0), ("compact", "compact", 0), ("compact all threads", "compact", os.cpu_count())):
    t = time.time(); model = WhisperModel(path, device="cpu", compute_type="int8", cpu_threads=threads); load = time.time() - t; t = time.time(); texts = []
    for code, a in clips: texts.append("".join(s.text for s in model.transcribe(a, language="en", word_timestamps=True, condition_on_previous_text=False)[0]))
    res[name] = texts; print("RESULT", name, "load", round(load, 1), "spent", round(time.time() - t, 1), "same as full", sum(x == y for x, y in zip(texts, res["full"])), "/", len(texts), flush=True); del model
for x, y in zip(res["full"], res["compact"]):
    if x != y: print("DIFF\n ", x, "\n ", y)
