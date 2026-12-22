# The app's "Auto" path: speech in another language, captions in English (language forced to English). Google FLEURS has
# the same sentences in every language, so the English transcript of the same sentence id is the reference.
import csv, io, json, sys, tarfile, time, urllib.request
import sacrebleu, soundfile as sf
from faster_whisper import WhisperModel
from faster_whisper.utils import download_model
repo, revision, n, code = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
base = "https://huggingface.co/datasets/google/fleurs/resolve/main/data"
def rows(c, split): return list(csv.reader(io.StringIO(urllib.request.urlopen(f"{base}/{c}/{split}.tsv").read().decode()), delimiter="\t", quoting=csv.QUOTE_NONE))
english = {r[0]: r[2] for s in ("train", "dev", "test") for r in rows("en_us", s)}
source = {r[1]: r[0] for r in rows(code, "dev") if r[0] in english}
model = WhisperModel(repo if revision == 'local' else download_model(repo, revision=revision), device="cpu", compute_type="int8")
items, seen, sec, spent = [], set(), 0, 0
with tarfile.open(urllib.request.urlretrieve(f"{base}/{code}/audio/dev.tar.gz", "dev.tar.gz")[0], mode="r:gz") as tar:
    for m in tar:
        name = m.name.split("/")[-1]
        if name not in source or source[name] in seen: continue
        audio, rate = sf.read(io.BytesIO(tar.extractfile(m).read()), dtype="float32")
        if not 5 < len(audio) / rate < 20: continue
        seen.add(source[name]); t = time.time()
        segs, _ = model.transcribe(audio, language="en", word_timestamps=True, condition_on_previous_text=False)
        hyp = "".join(s.text for s in segs).strip(); spent += time.time() - t; sec += len(audio) / rate
        items.append({"ref": english[source[name]], "hyp": hyp}); print("REF", items[-1]["ref"], "\nHYP", hyp, flush=True)
        if len(items) == n: break
score = sacrebleu.corpus_chrf([i["hyp"] for i in items], [[i["ref"] for i in items]]).score
print("RESULT", json.dumps({"repo": repo, "speech": code, "clips": len(items), "chrF": round(score, 1), "ascii_share": round(sum(c.isascii() for i in items for c in i["hyp"]) / max(1, sum(len(i["hyp"]) for i in items)), 2), "x_realtime": round(spent / sec, 2)}))
