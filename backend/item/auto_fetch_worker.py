"""Background worker that automatically fetches and saves preview images for
preview-less Items in the database.

Can be toggled ON/OFF at runtime from the GUI (`GET/POST /api/items/auto_fetch_worker/`).
Persists its enabled state in `auto_fetch_worker.json` so the setting survives
restarts (defaults to OFF until explicitly enabled by the user).

Fetch method routing per URL domain:
  - Pixiv / Poipiku  -> `force_method='playwright'`
  - Twitter / X      -> default cascade (Twitter GQL / gallery-dl / yt-dlp)
  - All other sites  -> `force_method='gallerydl'`
"""
import json
import logging
import os
import sys
import threading
from pathlib import Path
from urllib.parse import urlparse

from django.db import close_old_connections
from django.db.models import Exists, OuterRef, Q
from django.utils import timezone

logger = logging.getLogger(__name__)

DEFAULT_INTERVAL_SECONDS = 5
IDLE_POLL_SECONDS = 10

_lock = threading.Lock()
_stop_event = threading.Event()
_thread = None

_enabled = True
_keep_running_in_background = False
_interval_seconds = DEFAULT_INTERVAL_SECONDS
_config_loaded = False
_shutdown_callback = None

_failed_ids = set()
_processed_count = 0
_saved_count = 0
_current_item_id = None
_current_url = ''
_current_method = ''
_last_item_id = None
_last_error = ''
_last_finished_at = None


def resolve_fetch_method(url: str):
    """Determine `force_method` for `fetch_and_save_preview` based on URL host.

    - pixiv.net / pximg.net / poipiku.com -> 'playwright'
    - twitter.com / x.com                 -> None (default Twitter path)
    - anything else                       -> 'gallerydl'
    """
    host = (urlparse((url or '').strip()).hostname or '').lower()
    if (
        host == 'pixiv.net' or host.endswith('.pixiv.net')
        or host == 'pximg.net' or host.endswith('.pximg.net')
        or host == 'poipiku.com' or host.endswith('.poipiku.com')
    ):
        return 'playwright'
    if (
        host == 'twitter.com' or host.endswith('.twitter.com')
        or host == 'x.com' or host.endswith('.x.com')
    ):
        return None
    return 'gallerydl'


def _config_path() -> Path:
    user_dir = Path.home() / '.fanart_viewer'
    if user_dir.exists():
        return user_dir / 'auto_fetch_worker.json'
    return Path(__file__).resolve().parent.parent / 'data' / 'auto_fetch_worker.json'


def _load_config_locked():
    global _enabled, _keep_running_in_background, _interval_seconds, _config_loaded
    if _config_loaded:
        return
    _config_loaded = True
    try:
        cfg = _config_path()
        if cfg.exists():
            data = json.loads(cfg.read_text(encoding='utf-8'))
            if isinstance(data, dict):
                _enabled = bool(data.get('enabled', True))
                _keep_running_in_background = bool(data.get('keep_running_in_background', False))
                iv = data.get('interval_seconds')
                if isinstance(iv, int) and iv >= 1:
                    _interval_seconds = max(1, min(iv, 300))
    except Exception:
        logger.debug('auto_fetch_worker: failed to load config, using defaults', exc_info=True)


def _save_config_locked():
    try:
        cfg = _config_path()
        cfg.parent.mkdir(parents=True, exist_ok=True)
        cfg.write_text(
            json.dumps({
                'enabled': _enabled,
                'keep_running_in_background': _keep_running_in_background,
                'interval_seconds': _interval_seconds,
            }, indent=2),
            encoding='utf-8',
        )
    except Exception:
        logger.warning('auto_fetch_worker: failed to persist config', exc_info=True)


def is_background_resident_enabled() -> bool:
    """Return True if the app should stay resident in the background after the
    desktop window closes so pollers and auto-fetch keep running.
    """
    with _lock:
        _load_config_locked()
        return bool(_keep_running_in_background)


def register_shutdown_callback(cb):
    """Register launcher callback invoked when a client requests full process
    shutdown (e.g. turning off background resident mode from a re-opened window).
    """
    global _shutdown_callback
    with _lock:
        _shutdown_callback = cb


def request_shutdown() -> bool:
    """Stop the worker thread and invoke the launcher shutdown callback if set."""
    with _lock:
        _stop_event.set()
        cb = _shutdown_callback
    if cb is not None:
        threading.Thread(target=cb, name='resident-shutdown', daemon=True).start()
        return True
    return False


def _pending_queryset(exclude_failed=True):
    from .models import Item, PreviewImage

    qs = (
        Item.objects
        .exclude(link__isnull=True)
        .exclude(link='')
        .annotate(_has_pi=Exists(PreviewImage.objects.filter(item_id=OuterRef('pk'))))
        .filter(_has_pi=False)
        .filter(Q(preview_data__isnull=True) | Q(preview_data=b''))
    )
    if exclude_failed and _failed_ids:
        qs = qs.exclude(id__in=list(_failed_ids))
    return qs


def _process_one_item() -> bool:
    """Fetch and save preview images for the oldest eligible preview-less Item.
    Returns True if an item was attempted, False if no pending item exists.
    """
    global _processed_count, _saved_count, _current_item_id, _current_url
    global _current_method, _last_item_id, _last_error, _last_finished_at

    from .models import Item
    from .views import _call_fetch_and_save_preview

    item = _pending_queryset(exclude_failed=True).order_by('-id').first()
    if item is None:
        return False

    method = resolve_fetch_method(item.link)
    payload = {'url': item.link}
    if method:
        payload['force_method'] = method

    with _lock:
        _current_item_id = item.pk
        _current_url = item.link
        _current_method = method or 'default'

    ok = False
    err_msg = ''
    try:
        resp = _call_fetch_and_save_preview(item.pk, payload)
        status_code = getattr(resp, 'status_code', 500)
        if 200 <= status_code < 300:
            # Confirm preview was actually persisted
            refreshed = Item.objects.filter(pk=item.pk).first()
            if refreshed is not None and (refreshed.preview_images.exists() or bool(refreshed.preview_data)):
                ok = True
            else:
                err_msg = 'No preview saved'
        else:
            resp_data = getattr(resp, 'data', None)
            if isinstance(resp_data, dict):
                err_msg = str(resp_data.get('detail') or resp_data.get('error') or f'HTTP {status_code}')
            else:
                err_msg = f'HTTP {status_code}'
    except Exception as e:
        logger.exception('auto_fetch_worker: failed fetching item %s (%s)', item.pk, item.link)
        err_msg = str(e)

    with _lock:
        _processed_count += 1
        _last_item_id = item.pk
        _last_finished_at = timezone.now().isoformat()
        if ok:
            _saved_count += 1
            _failed_ids.discard(item.pk)
            _last_error = ''
        else:
            _failed_ids.add(item.pk)
            _last_error = f'#{item.pk}: {err_msg}'
        _current_item_id = None
        _current_url = ''
        _current_method = ''

    return True


def _worker_loop():
    logger.info('auto_fetch_worker: background loop started')
    try:
        while not _stop_event.is_set():
            with _lock:
                enabled = _enabled
                interval = _interval_seconds
            if not enabled:
                break

            try:
                from .drive_backup import is_write_locked
                if is_write_locked():
                    if _stop_event.wait(IDLE_POLL_SECONDS):
                        break
                    continue
            except Exception:
                pass

            attempted = False
            try:
                attempted = _process_one_item()
            except Exception:
                logger.exception('auto_fetch_worker: unexpected error in worker loop')
            finally:
                close_old_connections()

            wait_sec = interval if attempted else IDLE_POLL_SECONDS
            if _stop_event.wait(wait_sec):
                break
    finally:
        logger.info('auto_fetch_worker: background loop stopped')


def _ensure_thread_running_locked():
    global _thread
    if _thread is not None and _thread.is_alive():
        return
    _stop_event.clear()
    _thread = threading.Thread(target=_worker_loop, name='auto-fetch-worker', daemon=True)
    _thread.start()


def get_status() -> dict:
    with _lock:
        _load_config_locked()
        running = _thread is not None and _thread.is_alive()
        snapshot = {
            'enabled': _enabled,
            'keep_running_in_background': _keep_running_in_background,
            'running': running,
            'interval_seconds': _interval_seconds,
            'failed_count': len(_failed_ids),
            'processed_count': _processed_count,
            'saved_count': _saved_count,
            'current_item_id': _current_item_id,
            'current_url': _current_url,
            'current_method': _current_method,
            'last_item_id': _last_item_id,
            'last_error': _last_error,
            'last_finished_at': _last_finished_at,
        }
    try:
        snapshot['pending_count'] = _pending_queryset(exclude_failed=True).count()
    except Exception:
        snapshot['pending_count'] = 0
    return snapshot


def update_settings(
    enabled=None,
    keep_running_in_background=None,
    interval_seconds=None,
    reset_failed=False,
) -> dict:
    global _enabled, _keep_running_in_background, _interval_seconds, _last_error
    with _lock:
        _load_config_locked()
        if reset_failed:
            _failed_ids.clear()
            _last_error = ''
        if interval_seconds is not None:
            _interval_seconds = max(1, min(int(interval_seconds), 300))
        if keep_running_in_background is not None:
            _keep_running_in_background = bool(keep_running_in_background)
        if enabled is not None:
            new_enabled = bool(enabled)
            if new_enabled and not _enabled:
                _failed_ids.clear()
            _enabled = new_enabled
            if _enabled:
                _ensure_thread_running_locked()
            else:
                _stop_event.set()
        _save_config_locked()
    return get_status()


def maybe_autostart():
    """Called from AppConfig.ready() / launcher.py to start the background
    auto-fetch worker when enabled (enabled by default).
    """
    args = ' '.join(sys.argv[1:]).lower()
    if any(cmd in args for cmd in ('test', 'migrate', 'makemigrations', 'collectstatic', 'shell', 'check')):
        return
    # Under Django runserver autoreloader, only start in the actual serving child
    if 'runserver' in args and os.environ.get('RUN_MAIN') != 'true':
        return
    with _lock:
        _load_config_locked()
        if _enabled:
            _ensure_thread_running_locked()
