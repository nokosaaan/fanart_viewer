"""Standalone entry point for the PyInstaller-packaged distribution.

Boots the exact same Django app the docker workflow runs, but wired for a
single local user instead of docker-compose's multi-container setup:
SQLite instead of Postgres (see backend.settings' DB_ENGINE toggle), and
waitress (pure-Python, works fine frozen into a PyInstaller build, no
separate process to manage) instead of gunicorn/the poller's own container.

Everything this app persists (the DB, downloaded tagger models, the
locally-trained character classifier, the Twitter/Pixiv creds encryption
keys, the server log) lives under USER_DATA_DIR, NOT wherever the frozen
build's own files live (fanart_viewer.spec builds a `COLLECT()`/onedir
distribution, not `--onefile` — a folder next to the exe, not a temp
extraction dir — but nothing here should assume otherwise, since the
same code works with either). Only the frontend's static build (read-
only, identical every launch) is served straight out of the bundle itself.

The app window itself is a native pywebview window (not a browser tab) —
closing it ends the process. The build is windowed (console=False in
fanart_viewer.spec), so there's no console to see output in; everything
that would have printed to it goes to server.log under USER_DATA_DIR
instead (set up first, below, before anything else can print or log).

Startup order: fanart_viewer.spec's Splash screen (a lightweight Tk
window the bootloader itself shows, PyInstaller's own feature) covers
the gap before this script has even started running -- this module's
own imports, then django.setup() and friends, still take a moment, so
pyi_splash.update_text() below keeps it showing real progress instead of
a static image. Once that splash closes, the pywebview window (already
created, showing _LOADING_HTML's spinner) takes over, and
django.setup()/migrate/etc. run on a background thread (Django itself,
plus onnxruntime and friends pulled in transitively, take a few real
seconds to import — showing nothing during that stretch reads as a
hang). webview.start(func, args) is pywebview's own supported way to run
exactly this kind of background init after the window appears.
"""
import datetime
import logging
import os
import secrets
import sys
import threading
import time
from pathlib import Path

try:
    import pyi_splash  # only importable inside a PyInstaller-frozen build
except ImportError:
    pyi_splash = None

# --train-classifier lets exe/train.ps1 (Windows) / train.sh (Linux) run
# item.management.commands.train_character_classifier against this same
# frozen build, with no separate Python/venv needed — the exe ships with
# NO pretrained character classifier at all (a blank "canary" state; see
# that command's own docstring), so this is how a user actually grows one
# from their own DB, on their own schedule. Skips the webview/server/
# poller entirely; any args after the flag are forwarded verbatim as this
# command's own CLI options (e.g. --min-images, --include-multi-character).
TRAIN_FLAG = '--train-classifier'
IS_TRAINING_MODE = TRAIN_FLAG in sys.argv

# --run-gallery-dl: item.gallerydl_fetch normally shells out to a
# `gallery-dl` executable that pip's install creates on PATH -- which
# doesn't exist anywhere in a frozen build (only gallery_dl the PYTHON
# PACKAGE gets bundled, no separate wrapper binary). Detected there via
# sys.frozen and re-invoked as `[sys.executable, '--run-gallery-dl', *args]`
# instead -- this same exe, in a fresh child process (for the same
# isolation a real separate gallery-dl process would have; gallery_dl.
# main() itself mutates global config/logging state, not safe to call
# concurrently in-process). Everything after the flag is passed straight
# through as gallery-dl's own argv, and stdout/stderr are deliberately
# left untouched (no log-file redirect below) since the parent process's
# subprocess.run(capture_output=True) needs to see them directly, exactly
# like it would from a real standalone gallery-dl.
RUN_GALLERYDL_FLAG = '--run-gallery-dl'
IS_GALLERYDL_MODE = RUN_GALLERYDL_FLAG in sys.argv

if pyi_splash:
    if IS_TRAINING_MODE or IS_GALLERYDL_MODE:
        pyi_splash.close()
    else:
        pyi_splash.update_text('起動準備中…')

if IS_GALLERYDL_MODE:
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, 'reconfigure'):
            try:
                _stream.reconfigure(encoding='utf-8', errors='replace')
            except Exception:
                pass
    _flag_index = sys.argv.index(RUN_GALLERYDL_FLAG)
    _gallerydl_argv = sys.argv[_flag_index + 1:]
    import gallery_dl
    try:
        from item.extractors import register_custom_extractors
        register_custom_extractors()
    except Exception:
        pass

    sys.argv = ['gallery-dl', *_gallerydl_argv]
    sys.exit(gallery_dl.main())

class _DailyRotatingStream:
    """File-like sink for server.log that rotates it at midnight and prunes
    old backups, since the app (unlike a training run) can stay running for
    months and the file used to be opened once in 'a' mode for the whole
    process lifetime with no cap at all. Keeps the live file at the same
    `server.log` path (nothing else needs to change) and renames the old
    day's content to `server.log.YYYY-MM-DD` on rollover, mirroring
    logging.handlers.TimedRotatingFileHandler's own naming."""
    _KEEP_DAYS = 14

    def __init__(self, path: Path):
        self._path = path
        # Seeded from the existing file's mtime, not today(): the app is usually
        # closed and reopened on a later day, so an in-memory-only date would
        # never differ from "today" and a stale server.log would never rotate.
        self._date = (
            datetime.date.fromtimestamp(path.stat().st_mtime)
            if path.exists() else datetime.date.today()
        )
        self._file = open(path, 'a', encoding='utf-8', buffering=1)
        self._rotate_if_needed()
        self._prune_old()

    def _rotate_if_needed(self):
        today = datetime.date.today()
        if today == self._date:
            return
        self._file.close()
        if self._path.exists():
            self._path.replace(self._path.with_name(f'{self._path.name}.{self._date.isoformat()}'))
        self._date = today
        self._file = open(self._path, 'a', encoding='utf-8', buffering=1)
        self._prune_old()

    def _prune_old(self):
        cutoff = datetime.date.today() - datetime.timedelta(days=self._KEEP_DAYS)
        for backup in self._path.parent.glob(f'{self._path.name}.*'):
            try:
                if datetime.date.fromisoformat(backup.name[len(self._path.name) + 1:]) < cutoff:
                    backup.unlink()
            except ValueError:
                continue

    def write(self, s):
        self._rotate_if_needed()
        self._file.write(s)

    def flush(self):
        self._file.flush()


# --- Persistent per-user data directory -------------------------------
# ~/.fanart_viewer on every OS (Path.home() resolves to %USERPROFILE% on
# Windows) — deliberately NOT inside the install location, so an app
# update (replacing the exe) never touches the user's actual archive.
USER_DATA_DIR = Path.home() / '.fanart_viewer'
USER_DATA_DIR.mkdir(parents=True, exist_ok=True)

# windowed (console=False) builds have no console at all on Windows —
# sys.stdout/stderr can even be None there, so this has to happen before
# any print()/logging call, including ones further down this file. Training
# mode gets its own log file so a training run's (often long, verbose)
# output doesn't interleave with the running app's server.log; it's opened
# plain (no rotation) since classifier_training.py/train.sh/train.ps1 all
# tail that exact, single `training.log` path live for progress reporting
# and a training run is finite, unlike the server's own open-ended log.
if IS_TRAINING_MODE:
    _log_file = open(USER_DATA_DIR / 'training.log', 'a', encoding='utf-8', buffering=1)
else:
    _log_file = _DailyRotatingStream(USER_DATA_DIR / 'server.log')
sys.stdout = _log_file
sys.stderr = _log_file
logging.basicConfig(stream=_log_file, level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')

os.environ.setdefault('DB_ENGINE', 'sqlite3')
os.environ.setdefault('SQLITE_PATH', str(USER_DATA_DIR / 'db.sqlite3'))
# tagger.py's own _data_dir() already reads this exact env var — covers
# the downloaded base tagger model, the HF cache, AND the locally-trained
# character_classifier_*.joblib (all three live under _data_dir()).
os.environ.setdefault('TAGGER_CACHE_DIR', str(USER_DATA_DIR / 'tagger_cache'))
# Playwright's own Chromium download target — item/playwright_setup.py
# downloads Chromium here on first actual use (never bundled into the
# exe itself; only the Playwright package + its driver are). Redirecting
# this away from Playwright's OS-default cache dir means the download
# survives app updates and lives alongside this app's other data.
os.environ.setdefault('PLAYWRIGHT_BROWSERS_PATH', str(USER_DATA_DIR / 'playwright_browsers'))
os.environ.setdefault('DJANGO_DEBUG', '0')
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'backend.settings')
os.environ.setdefault('DJANGO_ALLOWED_HOSTS', '127.0.0.1,localhost')
# Gates force_method='playwright' in item/views.py -- an explicit opt-in
# for the docker deployment (where headless fetching is a meaningful
# resource/security tradeoff on a shared/exposed server), but the exe is
# a single local user's own machine already running this same code
# unattended, so there's no separate "should this be allowed" question
# to ask here the way there is there. Confirmed live: Playwright/headless
# fetch requests were silently 403ing before this was added.
os.environ.setdefault('HEADLESS_ALLOWED', '1')

# --- Bundle and Backend Path Setup -----------------------------------
def _bundle_path(relative):
    """Bundled, read-only assets — these DO live inside the PyInstaller
    extraction dir, since they're static per-build (rebuilt fresh every
    release) and the app never writes to them at runtime."""
    base = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    return os.path.normpath(os.path.join(base, relative))


os.environ.setdefault('FRONTEND_DIST', _bundle_path('frontend_dist'))

# Make the bundled `backend/` package importable — sys._MEIPASS points at
# wherever this build's own files actually live (the onedir folder here;
# a temp extraction dir for a `--onefile` build), and this script lives
# alongside `backend/` there (see fanart_viewer.spec's Analysis() datas).
_bundle_root = _bundle_path('.')
if all(os.path.normcase(os.path.normpath(p)) != os.path.normcase(_bundle_root) for p in sys.path):
    sys.path.insert(0, _bundle_root)
_dev_backend = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'backend'))
if os.path.isdir(_dev_backend) and all(os.path.normcase(os.path.normpath(p)) != os.path.normcase(_dev_backend) for p in sys.path):
    sys.path.insert(0, _dev_backend)

# A real random secret key, generated once and reused across launches,
# stored securely in the OS credential store (Windows Credential Manager /
# Keyring) rather than on disk in plaintext — regenerating it every launch
# would silently invalidate every existing session cookie/CSRF token each
# time the app restarts. Automatically migrates legacy secret_key.txt if present.
from security.keyring_store import get_or_create_persistent_key

os.environ.setdefault('DJANGO_SECRET_KEY', get_or_create_persistent_key(
    'django_secret_key',
    legacy_file_path=USER_DATA_DIR / 'secret_key.txt',
    generator=lambda: secrets.token_hex(32),
))

# Fernet encryption keys for stored credentials (Twitter, Pixiv, Drive, Poipiku, Gemini) —
# saved in the OS credential store (Windows Credential Manager / Keyring) so plaintext
# key files (*_creds_key.txt) are eliminated from disk. Existing key files are
# seamlessly migrated and cleaned up on first launch to preserve database decryption.
os.environ.setdefault('TWITTER_CREDS_ENC_KEY', get_or_create_persistent_key(
    'twitter_creds_key', legacy_file_path=USER_DATA_DIR / 'twitter_creds_key.txt',
))
os.environ.setdefault('PIXIV_CREDS_ENC_KEY', get_or_create_persistent_key(
    'pixiv_creds_key', legacy_file_path=USER_DATA_DIR / 'pixiv_creds_key.txt',
))
os.environ.setdefault('DRIVE_CREDS_ENC_KEY', get_or_create_persistent_key(
    'drive_creds_key', legacy_file_path=USER_DATA_DIR / 'drive_creds_key.txt',
))
os.environ.setdefault('POIPIKU_CREDS_ENC_KEY', get_or_create_persistent_key(
    'poipiku_creds_key', legacy_file_path=USER_DATA_DIR / 'poipiku_creds_key.txt',
))
os.environ.setdefault('GEMINI_CREDS_ENC_KEY', get_or_create_persistent_key(
    'gemini_creds_key', legacy_file_path=USER_DATA_DIR / 'gemini_creds_key.txt',
))

# Ensure on-disk .py files under _internal/{backend,item,security} always
# take precedence over any bytecode that might exist in PYZ, allowing
# build.ps1 / build.sh Fast-Sync mode to update backend code in seconds
# without re-running PyInstaller.
try:
    import pyimod02_importers

    if getattr(pyimod02_importers, 'pyz_archive', None) is not None:
        for _app_pkg in ('backend', 'item', 'security'):
            if os.path.isdir(_bundle_path(_app_pkg)):
                for _mod_key in [
                    k for k in pyimod02_importers.pyz_archive.toc
                    if k == _app_pkg or k.startswith(_app_pkg + '.')
                ]:
                    del pyimod02_importers.pyz_archive.toc[_mod_key]
        pyimod02_importers._pyz_tree = None
except ImportError:
    pass

HOST = '127.0.0.1'
PORT = 8000

_LOADING_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><style>
  body { margin:0; height:100vh; display:flex; align-items:center; justify-content:center;
         background:#0f172a; color:#e2e8f0; font-family:system-ui,sans-serif; }
  .wrap { display:flex; flex-direction:column; align-items:center; }
  .spinner { width:36px; height:36px; border:4px solid #334155; border-top-color:#3b82f6;
             border-radius:50%; animation:spin 0.8s linear infinite; margin-bottom:16px; }
  @keyframes spin { to { transform:rotate(360deg); } }
</style></head>
<body><div class="wrap"><div class="spinner"></div><div id="status">起動中…</div></div></body></html>
"""


def _set_status(window, text):
    """Updates _LOADING_HTML's status line via JS injection -- the
    pyi_splash-based splash screen (see fanart_viewer.spec) only covers
    the gap before this window exists at all; from here on, this is the
    one place progress is shown, so every step worth waiting on updates
    it (django.setup, migrate, starting the server)."""
    try:
        window.evaluate_js(f"document.getElementById('status').innerText = {text!r}")
    except Exception:
        pass


# Set by the window-closed handler below (see webview.start() at the
# bottom of this file) so every poller thread's sleep wakes up immediately
# instead of finishing out however many minutes are left on its current
# interval -- closing the app window is meant to actually stop background
# work, not leave it ticking away invisibly with no window to show for it
# (the exact "ghost task" this whole mechanism exists to prevent).
_shutdown_event = threading.Event()


def _load_management_command(name):
    """Import an `item` management command module directly and return an
    instance, instead of letting Django discover it by name. Name-based
    discovery (django.core.management.get_commands) lists the commands
    directory through pkgutil, which is unreliable in a frozen build where
    first-party sources live on disk next to the bundle; importing the module
    by its dotted path goes through the normal import system and always works
    (the module is bundled via hiddenimports in fanart_viewer.spec)."""
    import importlib

    module = importlib.import_module(f'item.management.commands.{name}')
    return module.Command()


def _poller_loop(platform, command):
    """In-process replacement for docker-compose's separate `poller`
    container (poller_entrypoint.sh -> manage.py poll_twitter_updates).
    There's no second process to run here, so this just calls the given
    management command's single-tick mode (`--once`, already exercised
    for manual testing) on a timer instead.

    One of these runs per platform (see the two threads started below)
    rather than a single shared loop -- Twitter's and Pixiv's
    PollerSettings rows are independent (see that model's own docstring
    for why), so each platform's own interval has to be able to elapse
    on its own schedule instead of both being forced onto whichever one
    ticks first.

    The command's own _tick() already no-ops quickly when disabled/no
    credentials are set, so this doesn't need to duplicate that check —
    but the sleep interval between ticks is this loop's own
    responsibility, and is re-read from PollerSettings every cycle (not
    cached at thread start) so a change made through the settings panel
    takes effect after the current tick, no restart needed.

    Stops as soon as _shutdown_event is set (checked both before starting
    a new tick and via the sleep below, so at most one tick still in
    flight ever runs after the window closes, never a fresh one) -- each
    platform's own resume/poll-state is DB-persisted per tick already
    (TwitterPollState/PixivPollState/PoipikuPollState and friends), so
    stopping between ticks, however abruptly, is exactly as safe as the
    normal steady-state gap between two ticks always already was; the
    next launch's loop just picks the resume state back up and continues
    from there, no explicit "save where we stopped" step needed.
    """
    from django.core.management import call_command
    from item.drive_backup import is_write_locked
    from item.models import PollerSettings

    while not _shutdown_event.is_set():
        if not is_write_locked():
            try:
                call_command(_load_management_command(command), once=True)
            except Exception:
                logging.getLogger(__name__).exception('%s tick failed', command)
        try:
            interval = PollerSettings.objects.get(platform=platform).interval_seconds
        except PollerSettings.DoesNotExist:
            interval = 360
        # Event.wait(timeout) returns True (immediately, if already set)
        # instead of blindly sleeping the full interval -- the difference
        # between "the app quits within a second" and "within up to
        # several minutes" of the window closing.
        if _shutdown_event.wait(interval):
            return


def _migrate_if_needed():
    """Runs migrate only when there are actually unapplied migrations,
    avoiding the massive post_migrate ContentType/Permission scan and table
    checks on every normal startup."""
    from django.db import connection
    from django.db.migrations.executor import MigrationExecutor
    from django.core.management import call_command

    try:
        # Enable WAL mode and normal synchronous for fast SQLite performance
        with connection.cursor() as cursor:
            cursor.execute("PRAGMA journal_mode=WAL;")
            cursor.execute("PRAGMA synchronous=NORMAL;")

        executor = MigrationExecutor(connection)
        targets = executor.loader.graph.leaf_nodes()
        plan = executor.migration_plan(targets)
        if plan:
            logging.getLogger(__name__).info("Unapplied migrations found (%d steps). Running migrate...", len(plan))
            call_command('migrate', interactive=False)
        else:
            logging.getLogger(__name__).info("Database schema is up to date. Skipping migrate.")
    except Exception as e:
        logging.getLogger(__name__).warning("Migration check fallback (%s), running standard migrate...", e)
        call_command('migrate', interactive=False)


def _start_backend(window):
    """Runs on a background thread — see webview.start() below — so the
    loading window (already showing) doesn't have to wait for Django and
    its heavier transitive imports (onnxruntime etc.), migrate, and the
    servers to start. Swaps the window over to the real app once waitress
    actually answers a request.

    NOTE: modules Django only ever loads dynamically by name (from string
    settings: DJANGO_SETTINGS_MODULE, ROOT_URLCONF, INSTALLED_APPS,
    MIDDLEWARE, REST_FRAMEWORK's various DEFAULT_*_CLASSES) are invisible
    to PyInstaller's static import analysis, so without help each one is
    silently left out of the frozen build and django.setup() fails with
    ModuleNotFoundError despite the build itself completing without
    error. Deliberately NOT force-imported here with a plain `import`
    statement — item.models (transitively pulled in by item.urls/
    item.views) defines actual model classes, which requires
    django.setup() to have already run (AppRegistryNotReady otherwise),
    so any such import must happen AFTER setup(), not before. Instead,
    every one of these is listed as a --hidden-import in the PyInstaller
    spec (see fanart_viewer.spec) — that only affects what gets bundled,
    not when this script executes anything, so django.setup() below
    still imports each of them itself, in Django's own correct order.
    """
    # The pywebview window (with its own _LOADING_HTML spinner) is already
    # showing by the time this runs (webview.start() shows it before
    # spawning this function's thread) -- close the bootloader splash now
    # rather than at the very end, so the two loading indicators don't
    # stack on top of each other for this whole function's duration.
    if pyi_splash:
        pyi_splash.close()
    _set_status(window, 'アプリを初期化中…')

    try:
        import django

        django.setup()

        from django.core.management import call_command

        _set_status(window, 'データベースを準備中…')

        # Run migrate only when unapplied migrations exist, skipping on normal starts
        _migrate_if_needed()

        # Unattended background fetching without having asked first isn't
        # something a personal, per-user install should just start doing on
        # its own — unlike PollerSettings' own field-level default (True,
        # which matches the existing always-on docker `poller` service's
        # behavior for anyone already relying on it), this only ever creates
        # each platform's row disabled, and only if it doesn't already exist
        # yet (so a choice made through the settings panel on an earlier
        # launch is never overwritten back to disabled).
        from item.models import PollerSettings

        PollerSettings.objects.get_or_create(platform='twitter', defaults={'enabled': False})
        PollerSettings.objects.get_or_create(platform='pixiv', defaults={'enabled': False})
        PollerSettings.objects.get_or_create(platform='poipiku', defaults={'enabled': False})

        from item import auto_fetch_worker

        auto_fetch_worker.register_shutdown_callback(_shutdown_all)
        auto_fetch_worker.maybe_autostart()

        from waitress import serve

        from backend.wsgi import application

        _set_status(window, 'サーバーを起動中…')

        threading.Thread(target=_poller_loop, args=('twitter', 'poll_twitter_updates'), daemon=True).start()
        threading.Thread(target=_poller_loop, args=('pixiv', 'poll_pixiv_bookmarks'), daemon=True).start()
        threading.Thread(target=_poller_loop, args=('poipiku', 'poll_poipiku_bookmarks'), daemon=True).start()
        threading.Thread(target=lambda: serve(application, host=HOST, port=PORT), daemon=True).start()

        logging.getLogger(__name__).info(
            'fanart_viewer starting at http://%s:%s/ (data: %s)', HOST, PORT, USER_DATA_DIR
        )

        import urllib.request

        # Any HTTP response (even a 404/500) proves waitress is accepting
        # connections, which is all this needs to know -- urlopen() raises
        # HTTPError for those, so they must be caught separately from a
        # genuine "not listening yet" connection failure (URLError), or
        # every retry here would burn its full timeout for no reason.
        import urllib.error

        url = f'http://{HOST}:{PORT}/'
        for _ in range(60):
            try:
                urllib.request.urlopen(url, timeout=1)
                break
            except urllib.error.HTTPError:
                break
            except Exception:
                time.sleep(0.5)

        window.load_url(url)
    except Exception as exc:
        logging.getLogger(__name__).exception('Failed to start backend')
        _set_status(window, f'起動エラー: {exc} (詳細は .fanart_viewer/server.log を確認してください)')


def _run_training_mode():
    """No webview/server/poller at all -- just runs the management
    command to completion (or failure) and exits. See TRAIN_FLAG's
    comment above for why this exists."""
    import django

    django.setup()

    _migrate_if_needed()

    extra_args = [a for a in sys.argv[1:] if a != TRAIN_FLAG]
    logging.getLogger(__name__).info('Starting train_character_classifier %s', extra_args)
    try:
        # Run the command class directly (see _load_management_command) so
        # CLI parsing still works but no name-based discovery is needed.
        _load_management_command('train_character_classifier').run_from_argv(
            ['fanart_viewer', 'train_character_classifier', *extra_args]
        )
        sys.exit(0)
    except SystemExit as e:
        # execute_from_command_line calls sys.exit() itself on completion
        # (success or a handled CommandError) -- let that determine our
        # own exit code instead of masking it.
        raise
    except Exception:
        logging.getLogger(__name__).exception('train_character_classifier crashed')
        sys.exit(1)


def _is_backend_already_running() -> bool:
    """Return True if a resident fanart_viewer backend is already listening on
    HOST:PORT (started by an earlier launch with keep_running_in_background=True).
    """
    import urllib.error
    import urllib.request

    url = f'http://{HOST}:{PORT}/'
    try:
        urllib.request.urlopen(url, timeout=0.8)
        return True
    except urllib.error.HTTPError:
        return True
    except Exception:
        return False


def _shutdown_all():
    """Stop all background pollers/workers, close any open login browser, and
    exit the process cleanly.
    """
    _shutdown_event.set()
    try:
        from item import browser_login

        browser_login.shutdown()
    except Exception:
        logging.getLogger(__name__).exception('browser_login.shutdown failed during app close')

    def _force_exit_soon():
        time.sleep(3)
        os._exit(0)

    threading.Thread(target=_force_exit_soon, daemon=True).start()


def _on_window_closed():
    """Fires once the pywebview window is actually gone.

    When the user has opted into background resident mode
    (`auto_fetch_worker.is_background_resident_enabled()`), keep the server,
    social pollers, and auto-fetch worker alive in the background (only closing
    any stray browser_login window). Re-launching fanart_viewer will attach to
    this already-running backend immediately.

    Otherwise (the default), shut everything down and exit cleanly.
    """
    keep_bg = False
    try:
        from item import auto_fetch_worker

        keep_bg = auto_fetch_worker.is_background_resident_enabled()
    except Exception:
        logging.getLogger(__name__).exception('Failed to read auto_fetch_worker background resident setting')
        keep_bg = False

    if keep_bg:
        logging.getLogger(__name__).info(
            'Window closed with keep_running_in_background=True; keeping pollers/workers resident.'
        )
        try:
            from item import browser_login

            browser_login.shutdown()
        except Exception:
            logging.getLogger(__name__).exception('browser_login.shutdown failed during background minimize')
        return

    _shutdown_all()


if __name__ == '__main__':
    if IS_TRAINING_MODE:
        _run_training_mode()
    else:
        import webview  # noqa: E402

        if _is_backend_already_running():
            # A resident background instance is already serving on HOST:PORT —
            # attach a fresh window directly to it instead of starting a second
            # backend/poller process.
            if pyi_splash:
                pyi_splash.close()
            url = f'http://{HOST}:{PORT}/'
            window = webview.create_window('fanart_viewer', url=url, width=1280, height=860)
            webview.start(private_mode=False)
            os._exit(0)

        window = webview.create_window('fanart_viewer', html=_LOADING_HTML, width=1280, height=860)
        window.events.closed += _on_window_closed
        # private_mode defaults to True in pywebview, which wipes the
        # WebView2 profile (and with it localStorage — auth token, tour
        # "don't show again" flags, etc.) on every close. Without this, the
        # frontend's own "ask once, remember forever" gates re-trigger on
        # every single launch instead of actually remembering anything.
        webview.start(_start_backend, args=(window,), private_mode=False)

        # If the user closed the window while background resident mode is ON,
        # keep the main thread alive so the daemon poller/worker/server threads
        # continue running until a shutdown is requested.
        try:
            from item import auto_fetch_worker

            if auto_fetch_worker.is_background_resident_enabled() and not _shutdown_event.is_set():
                _shutdown_event.wait()
        except Exception:
            pass
