import datetime
import json
import logging
import os
import re
import threading
import time
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2 import service_account

DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
FOLDER_MIME = "application/vnd.google-apps.folder"
FILE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,128}$")

ID_MONTH_MAP = {
    "januari": 1, "jan": 1, "january": 1,
    "februari": 2, "feb": 2, "february": 2,
    "maret": 3, "mar": 3, "march": 3,
    "april": 4, "apr": 4,
    "mei": 5, "may": 5,
    "juni": 6, "jun": 6, "june": 6,
    "juli": 7, "jul": 7, "july": 7,
    "agustus": 8, "agu": 8, "aug": 8, "august": 8,
    "september": 9, "sep": 9, "sept": 9,
    "oktober": 10, "okt": 10, "oct": 10, "october": 10,
    "november": 11, "nov": 11,
    "desember": 12, "des": 12, "dec": 12, "december": 12,
}

SHORT_MONTH_LABELS = {
    1: "Jan", 2: "Feb", 3: "Mar", 4: "Apr",
    5: "May", 6: "Jun", 7: "Jul", 8: "Aug",
    9: "Sep", 10: "Oct", 11: "Nov", 12: "Dec",
}

TRAILING_DATE_RE = re.compile(
    r"^(.*?)(?:[\s\-–—]+)(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})\s*$"
)
LEVEL1_MONTH_RE = re.compile(
    r"^([A-Za-z]+)(?:\s+(\d{4}))?\s*$"
)


def parse_chapter_folder(name: str) -> dict:
    """Parse a Level 1 Drive folder name (Indonesian/English month + optional year, or special chapter)."""
    raw = str(name or "").strip()
    m = LEVEL1_MONTH_RE.match(raw)
    if m:
        word = m.group(1).lower()
        year_str = m.group(2)
        month_num = ID_MONTH_MAP.get(word)
        if month_num:
            year_num = int(year_str) if year_str else None
            return {
                "label": raw,
                "is_month": True,
                "year": year_num,
                "month": month_num,
                "sort_key": (0, year_num if year_num is not None else 9999, month_num, raw.lower()),
            }
    return {
        "label": raw or "Moments",
        "is_month": False,
        "year": None,
        "month": None,
        "sort_key": (1, 9999, 99, raw.lower()),
    }


def parse_moment_folder(name: str) -> dict:
    """Parse a Level 2 Drive folder name like 'Place - 03/04/2026' or 'Place 03/04/2026'."""
    raw = str(name or "").strip()
    m = TRAILING_DATE_RE.match(raw)
    if m:
        title = m.group(1).strip(" -–—\t") or raw
        day, month, year = int(m.group(2)), int(m.group(3)), int(m.group(4))
        try:
            dt = datetime.date(year, month, day)
            date_iso = dt.isoformat()
            date_label = f"{dt.day} {SHORT_MONTH_LABELS[dt.month]} {dt.year}"
            return {
                "title": title,
                "date_iso": date_iso,
                "date_label": date_label,
            }
        except ValueError:
            pass
    return {
        "title": raw or "Untitled Moment",
        "date_iso": "",
        "date_label": "",
    }


def upgrade_thumbnail_url(url: str | None, max_size: int = 640) -> str | None:
    """Resize Google Drive thumbnail URL from default =s220 to a crisp Polaroid size."""
    if not url:
        return None
    if re.search(r"=s\d+$", url):
        return re.sub(r"=s\d+$", f"=s{max_size}", url)
    if "=s" in url:
        return re.sub(r"=s\d+", f"=s{max_size}", url)
    return f"{url}=s{max_size}"


class DriveService:
    """Indexes a 2-level Google Drive folder tree with background-refreshed TTL caching."""

    def __init__(
        self,
        folder_id: str | None = None,
        service_account_json: str | None = None,
        cache_ttl: int | None = None,
    ):
        self.folder_id = (
            folder_id if folder_id is not None else os.getenv("GOOGLE_DRIVE_FOLDER_ID", "")
        ).strip()
        self.service_account_raw = (
            service_account_json
            if service_account_json is not None
            else os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON", "")
        ).strip()
        try:
            ttl_val = int(
                cache_ttl if cache_ttl is not None else os.getenv("GOOGLE_DRIVE_CACHE_TTL", "600")
            )
        except ValueError:
            ttl_val = 600
        self.cache_ttl = max(30, ttl_val)

        self._lock = threading.Lock()
        self._http = requests.Session()
        adapter = HTTPAdapter(pool_connections=16, pool_maxsize=32)
        self._http.mount("https://", adapter)
        self._http.mount("http://", adapter)
        self._creds = None
        self._manifest: dict | None = None
        self._file_index: dict[str, dict] = {}
        self._cached_at: float = 0.0
        self._refreshing: bool = False
        self._last_error: str | None = None

    @property
    def is_configured(self) -> bool:
        return bool(self.folder_id and self.service_account_raw)

    def _load_credentials(self):
        with self._lock:
            if self._creds is not None:
                if not self._creds.valid:
                    self._creds.refresh(GoogleAuthRequest())
                return self._creds

            raw = self.service_account_raw
            if raw.startswith("{"):
                info = json.loads(raw)
                creds = service_account.Credentials.from_service_account_info(
                    info, scopes=DRIVE_SCOPES
                )
            else:
                path = Path(raw).expanduser()
                if not path.is_file():
                    raise FileNotFoundError(f"Google service account JSON not found at '{path}'.")
                creds = service_account.Credentials.from_service_account_file(
                    str(path), scopes=DRIVE_SCOPES
                )
            creds.refresh(GoogleAuthRequest())
            self._creds = creds
            return creds

    def _auth_headers(self) -> dict[str, str]:
        creds = self._load_credentials()
        return {"Authorization": f"Bearer {creds.token}"}

    def _list_children(self, parent_id: str, extra_filter: str = "", fields: str = "") -> list[dict]:
        q_parts = [f"'{parent_id}' in parents", "trashed = false"]
        if extra_filter:
            q_parts.append(extra_filter)
        query = " and ".join(q_parts)
        default_fields = "nextPageToken, files(id, name, mimeType, thumbnailLink, createdTime, imageMediaMetadata(width,height), videoMediaMetadata(width,height,durationMillis), size)"
        use_fields = fields or default_fields

        results: list[dict] = []
        page_token: str | None = None
        while True:
            params = {
                "q": query,
                "fields": use_fields,
                "pageSize": 1000,
                "supportsAllDrives": "true",
                "includeItemsFromAllDrives": "true",
            }
            if page_token:
                params["pageToken"] = page_token
            resp = self._http.get(
                f"{DRIVE_API_BASE}/files",
                headers=self._auth_headers(),
                params=params,
                timeout=20,
            )
            resp.raise_for_status()
            payload = resp.json()
            results.extend(payload.get("files") or [])
            page_token = payload.get("nextPageToken")
            if not page_token:
                break
        return results

    def _build_manifest_sync(self) -> tuple[dict, dict[str, dict]]:
        if not self.is_configured:
            return self._empty_manifest(configured=False), {}

        level1_raw = self._list_children(
            self.folder_id,
            extra_filter=f"mimeType = '{FOLDER_MIME}'",
            fields="nextPageToken, files(id, name, mimeType)",
        )

        chapters_with_key = []
        file_index: dict[str, dict] = {}
        total_photos = 0
        total_videos = 0

        for ch_folder in level1_raw:
            ch_meta = parse_chapter_folder(ch_folder.get("name") or "")
            level2_raw = self._list_children(
                ch_folder["id"],
                extra_filter=f"mimeType = '{FOLDER_MIME}'",
                fields="nextPageToken, files(id, name, mimeType)",
            )

            moments = []
            ch_photo_count = 0
            ch_video_count = 0

            for mo_folder in level2_raw:
                mo_meta = parse_moment_folder(mo_folder.get("name") or "")
                media_raw = self._list_children(
                    mo_folder["id"],
                    extra_filter="(mimeType contains 'image/' or mimeType contains 'video/')",
                )
                items = []
                for f in media_raw:
                    fid = f.get("id")
                    mime = str(f.get("mimeType") or "")
                    if not fid or not FILE_ID_RE.match(fid):
                        continue
                    is_video = mime.startswith("video/")
                    thumb_link = upgrade_thumbnail_url(f.get("thumbnailLink"))
                    size_int = None
                    try:
                        if f.get("size") is not None:
                            size_int = int(f["size"])
                    except (TypeError, ValueError):
                        size_int = None

                    meta_block = f.get("videoMediaMetadata" if is_video else "imageMediaMetadata") or {}
                    item_obj = {
                        "id": fid,
                        "name": str(f.get("name") or ""),
                        "mime_type": mime,
                        "is_video": is_video,
                        "created_time": str(f.get("createdTime") or ""),
                        "width": meta_block.get("width"),
                        "height": meta_block.get("height"),
                        "size": size_int,
                    }
                    items.append(item_obj)
                    file_index[fid] = {
                        **item_obj,
                        "thumbnail_link": thumb_link,
                    }
                    if is_video:
                        total_videos += 1
                        ch_video_count += 1
                    else:
                        total_photos += 1
                        ch_photo_count += 1

                items.sort(key=lambda x: (x["created_time"], x["name"].lower()))
                moments.append({
                    "id": mo_folder["id"],
                    "title": mo_meta["title"],
                    "date_iso": mo_meta["date_iso"],
                    "date_label": mo_meta["date_label"],
                    "count": len(items),
                    "items": items,
                })

            moments.sort(
                key=lambda m: (
                    0 if m["date_iso"] else 1,
                    m["date_iso"] or "9999-99-99",
                    m["title"].lower(),
                )
            )

            chapters_with_key.append((
                ch_meta["sort_key"],
                {
                    "id": ch_folder["id"],
                    "label": ch_meta["label"],
                    "is_month": ch_meta["is_month"],
                    "year": ch_meta["year"],
                    "month": ch_meta["month"],
                    "moment_count": len(moments),
                    "photo_count": ch_photo_count,
                    "video_count": ch_video_count,
                    "count": ch_photo_count + ch_video_count,
                    "moments": moments,
                },
            ))

        chapters_with_key.sort(key=lambda pair: pair[0])
        chapters = [pair[1] for pair in chapters_with_key]
        updated_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
        manifest = {
            "configured": True,
            "chapters": chapters,
            "total_photos": total_photos,
            "total_videos": total_videos,
            "total_items": total_photos + total_videos,
            "updated_at": updated_iso,
            "refreshing": False,
            "error": None,
        }
        return manifest, file_index

    def _empty_manifest(self, configured: bool, error: str | None = None) -> dict:
        return {
            "configured": configured,
            "chapters": [],
            "total_photos": 0,
            "total_videos": 0,
            "total_items": 0,
            "updated_at": None,
            "refreshing": False,
            "error": error,
        }

    def set_manifest_for_testing(self, manifest: dict, file_index: dict[str, dict]) -> None:
        """Populate cache directly (used by automated tests)."""
        with self._lock:
            self._manifest = manifest
            self._file_index = dict(file_index)
            self._cached_at = time.time()
            self._last_error = None
            self._refreshing = False

    def _refresh_in_background(self) -> None:
        with self._lock:
            if self._refreshing or not self.is_configured:
                return
            self._refreshing = True

        def _worker():
            try:
                manifest, file_index = self._build_manifest_sync()
                with self._lock:
                    self._manifest = manifest
                    self._file_index = file_index
                    self._cached_at = time.time()
                    self._last_error = None
                    self._refreshing = False
                logging.info(
                    "Drive manifest refreshed: %d chapters, %d items",
                    len(manifest.get("chapters") or []),
                    manifest.get("total_items", 0),
                )
            except Exception as exc:
                logging.warning("Google Drive background refresh failed: %s", exc)
                with self._lock:
                    self._last_error = "Could not sync with Google Drive right now."
                    self._refreshing = False

        threading.Thread(target=_worker, daemon=True).start()

    def trigger_background_refresh(self) -> None:
        self._refresh_in_background()

    def get_manifest(self, force_refresh: bool = False) -> dict:
        with self._lock:
            cached = self._manifest
            age = time.time() - self._cached_at if self._cached_at else float("inf")
            refreshing = self._refreshing
            last_error = self._last_error

        if not self.is_configured and cached is None:
            return self._empty_manifest(configured=False)

        if cached is not None and not force_refresh:
            if age >= self.cache_ttl and not refreshing and self.is_configured:
                self._refresh_in_background()
                refreshing = True
            return {**cached, "refreshing": refreshing, "error": last_error}

        # First load or forced manual refresh
        if not self.is_configured:
            return cached if cached is not None else self._empty_manifest(configured=False)

        try:
            manifest, file_index = self._build_manifest_sync()
            with self._lock:
                self._manifest = manifest
                self._file_index = file_index
                self._cached_at = time.time()
                self._last_error = None
            return manifest
        except Exception as exc:
            logging.warning("Google Drive manifest sync failed: %s", exc)
            err_msg = "Could not sync with Google Drive right now."
            with self._lock:
                self._last_error = err_msg
                if self._manifest is not None:
                    return {**self._manifest, "refreshing": False, "error": err_msg}
            return self._empty_manifest(configured=True, error=err_msg)

    def get_file_entry(self, file_id: str) -> dict | None:
        """Strictly validate file_id format and confirm membership in the cached Drive manifest."""
        if not file_id or not FILE_ID_RE.match(file_id):
            return None
        with self._lock:
            entry = self._file_index.get(file_id)
            return dict(entry) if entry else None

    def open_media_stream(
        self,
        file_id: str,
        size: str | None = None,
        range_header: str | None = None,
    ) -> tuple[requests.Response, dict]:
        """Open a streaming response for an indexed Drive file (thumbnail or full media with Range)."""
        entry = self.get_file_entry(file_id)
        if not entry:
            raise KeyError("File not indexed in manifest")

        headers = self._auth_headers()
        use_thumb = (size or "").lower() == "thumb"
        thumb_url = entry.get("thumbnail_link")

        if use_thumb and thumb_url:
            resp = self._http.get(thumb_url, headers=headers, stream=True, timeout=20)
            if resp.status_code == 200:
                return resp, entry
            resp.close()

        # Full-resolution or video stream (supports Range requests)
        if range_header:
            headers["Range"] = range_header
        resp = self._http.get(
            f"{DRIVE_API_BASE}/files/{file_id}",
            headers=headers,
            params={"alt": "media", "supportsAllDrives": "true"},
            stream=True,
            timeout=30,
        )
        return resp, entry
