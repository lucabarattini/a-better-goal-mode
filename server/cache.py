import json
import os
import tempfile
from functools import lru_cache
from pathlib import Path

from google.cloud import storage

CONVERTER_VERSION = "datalab-balanced-1"
LOCAL_CACHE_DIR = Path(os.environ.get("ABGM_CACHE_DIR", Path.home() / ".cache" / "a-better-goal-mode" / "server"))


# ----- GCS bucket when ABGM_CACHE_BUCKET is set, otherwise None (local folder) -----
@lru_cache(maxsize=1)
def get_bucket():
    name = os.environ.get("ABGM_CACHE_BUCKET")
    return storage.Client().bucket(name) if name else None


# ----- Read one object as bytes, or None when it does not exist -----
def read_object(key):
    gcs = get_bucket()
    if gcs is not None:
        blob = gcs.blob(key)
        return blob.download_as_bytes() if blob.exists() else None

    path = LOCAL_CACHE_DIR / key
    return path.read_bytes() if path.exists() else None


# ----- Write one object, atomically when the cache is a local folder -----
def write_object(key, data, content_type="text/markdown; charset=utf-8"):
    data = data.encode("utf-8") if isinstance(data, str) else data
    gcs = get_bucket()
    if gcs is not None:
        gcs.blob(key).upload_from_string(data, content_type=content_type)
        return

    path = LOCAL_CACHE_DIR / key
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    with os.fdopen(handle, "wb") as stream:
        stream.write(data)
    os.replace(temp, path)


# ----- Object key of a cached file; demo files live under demo/ and never expire -----
def build_key(kind, sha256, demo=False, model=None):
    prefix = "demo/" if demo else ""
    if kind == "ingested":
        return f"{prefix}ingested/{CONVERTER_VERSION}/{sha256}.md"
    if kind == "notes":
        return f"{prefix}notes/{model}/{sha256}.md"
    if kind == "pdf":
        return f"{prefix}pdfs/{sha256}.pdf"

    raise ValueError(f"Unknown cache kind {kind}")


# ----- First hit among the demo and the user copy of a cached file -----
def find_cached(kind, sha256, model=None):
    for demo in (True, False):
        data = read_object(build_key(kind, sha256, demo, model))
        if data is not None:
            return data

    return None


# ----- Read a small JSON document, or a default when missing -----
def read_json(key, default):
    data = read_object(key)
    return json.loads(data) if data else default


# ----- Write a small JSON document -----
def write_json(key, value):
    write_object(key, json.dumps(value, indent=1), "application/json")
