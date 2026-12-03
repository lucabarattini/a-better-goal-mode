import asyncio
import hashlib
import os

from starlette.requests import Request
from starlette.responses import JSONResponse

from scripts import cache
from scripts.config import check_bearer_header, skill

MAX_PDF_BYTES = 20 * 1024 * 1024
DATALAB_PARALLEL_LIMIT = asyncio.Semaphore(4)


# ----- Convert PDF bytes to an ingested file, from the cache when the same PDF was seen -----
async def convert_pdf_bytes(data, filename, rerun=False, demo=False):
    sha256 = hashlib.sha256(data).hexdigest()

    cached = None if rerun else cache.find_cached("ingested", sha256)
    if cached is not None:
        markdown = cached.decode("utf-8")
        meta, pages = skill.parse_ingested(markdown)
        return {
            "filename": skill.slugify_title(meta.get("title", filename), sha256) + ".md",
            "markdown": markdown,
            "pages": len(pages),
            "ocr_pages": meta.get("ocr_pages") or [],
            "injection_flags": meta.get("injection_flags") or [],
            "sha256": sha256,
            "cached": True,
        }

    api_key = os.environ.get("DATALAB_API_KEY")
    if not api_key:
        raise skill.AbortError("The server has no DATALAB_API_KEY")
    async with DATALAB_PARALLEL_LIMIT:
        raw = await asyncio.to_thread(skill.convert_with_datalab, data, filename, api_key)

    result = skill.build_ingested_file(
        raw["markdown"], raw["meta_title"], raw["ocr_pages"], filename, sha256, raw["page_count"]
    )
    await asyncio.to_thread(cache.write_object, cache.build_key("ingested", sha256, demo), result["markdown"])
    if demo or rerun:
        await asyncio.to_thread(cache.write_object, cache.build_key("pdf", sha256, demo), data, "application/pdf")

    return {**result, "sha256": sha256, "cached": False}


# ----- POST /convert: one PDF in, the ingested markdown out (Bearer required) -----
async def serve_convert(request: Request):
    if not check_bearer_header(request.headers.get("authorization")):
        return JSONResponse({"error": "unauthorized"}, status_code=401)

    form = await request.form(max_files=1, max_part_size=MAX_PDF_BYTES)
    upload = form.get("file")
    if upload is None or not hasattr(upload, "read"):
        return JSONResponse({"error": "send one PDF in the 'file' field"}, status_code=400)
    data = await upload.read()
    if len(data) > MAX_PDF_BYTES:
        return JSONResponse({"error": "PDF larger than 20 MB"}, status_code=413)
    if not data.startswith(b"%PDF"):
        return JSONResponse({"error": "not a PDF"}, status_code=400)

    try:
        result = await convert_pdf_bytes(data, upload.filename or "upload.pdf")
    except skill.AbortError as error:
        return JSONResponse({"error": skill.redact(error)}, status_code=502)

    return JSONResponse(result)
