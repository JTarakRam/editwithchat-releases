# Speed and accuracy of a faster-whisper model on public speech with human transcripts (google/fleurs, CC BY 4.0).
import csv, io, json, re, sys, tarfile, time, unicodedata, urllib.request
import numpy as np, soundfile as sf
from faster_whisper import WhisperModel
repo, revision, n, only = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
base = "https://huggingface.co/datasets/google/fleurs/resolve/main/data"
def norm(s): return " ".join("".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in s.lower()).split())
def dist(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        prev, row[0] = row[0], i
        for j, y in enumerate(b, 1): prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (x != y))
    return row[-1]
from faster_whisper.utils import download_model
path = download_model(repo, revision=revision)
t = time.time(); model = WhisperModel(path, device="cpu", compute_type="int8"); load = time.time() - t
out = {"repo": repo, "load": load, "langs": {}}
for code, lang in (("te_in", "te"), ("hi_in", "hi"), ("en_us", "en")):
    if lang != only: continue
    rows = {r[1]: r[3] for r in csv.reader(io.StringIO(urllib.request.urlopen(f"{base}/{code}/dev.tsv").read().decode()), delimiter="\t", quoting=csv.QUOTE_NONE)}
    clips, sec, spent, ce, cn, we, wn, right = [], 0, 0, 0, 0, 0, 0, 0
    with tarfile.open(urllib.request.urlretrieve(f"{base}/{code}/audio/dev.tar.gz", "dev.tar.gz")[0], mode="r:gz") as tar:
        for m in tar:
            name = m.name.split("/")[-1]
            if name not in rows: continue
            audio, rate = sf.read(io.BytesIO(tar.extractfile(m).read()), dtype="float32"); assert rate == 16000
            if not 5 < len(audio) / rate < 20: continue
            t = time.time(); segs, _ = model.transcribe(audio, language=lang, word_timestamps=True, condition_on_previous_text=False); words = [w for s in segs for w in (s.words or [])]; dt = time.time() - t
            _, info = model.transcribe(audio, language=None); right += info.language == lang
            ref, hyp = norm(rows[name]), norm("".join(w.word for w in words))
            clips.append({"file": name, "ref": ref, "hyp": hyp, "seconds": dt, "starts": [[w.word, round(float(w.start), 2)] for w in words]})
            sec += len(audio) / rate; spent += dt; ce += dist(ref, hyp); cn += len(ref); we += dist(ref.split(), hyp.split()); wn += len(ref.split())
            if len(clips) == n: break
    out["langs"][lang] = {"clips": len(clips), "audio_s": round(sec, 1), "spent_s": round(spent, 1), "x_realtime": round(spent / sec, 2), "char_error": round(ce / cn, 3), "word_error": round(we / wn, 3), "language_found": f"{right}/{len(clips)}", "items": clips}
    print(lang, {k: v for k, v in out["langs"][lang].items() if k != "items"}, "load", round(load, 1), flush=True)
json.dump(out, open("result.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
