"""Queue helpers shared by the bookmark/like pollers (poll_twitter_updates,
poll_pixiv_bookmarks, poll_poipiku_bookmarks).

"Fetched" is what the Item says (it has preview images), not what the queue row
says. A row whose fetch failed is therefore not finished: it goes back to the
queue and is tried again later, so a stretch of failures (a network outage, say)
does not leave a gap. Only after MAX_ATTEMPTS failures is it parked as 'failed',
and `manage.py retry_failed_fetches` puts those back.
"""
import re

from django.utils import timezone

from .models import SocialFetchQueueItem

MAX_ATTEMPTS = 10

_TWITTER_STATUS_RE = re.compile(r'(?:twitter\.com|x\.com)/([^/\s]+)/status/(\d+)', re.IGNORECASE)
_PIXIV_ARTWORK_RE = re.compile(r'pixiv\.net/(?:[a-z]{2}/)?artworks/(\d+)', re.IGNORECASE)
_PIXIV_ILLUST_RE = re.compile(r'pixiv\.net/.*[?&]illust_id=(\d+)', re.IGNORECASE)
_POIPIKU_ILLUST_RE = re.compile(r'poipiku\.com/\d+/(\d+)(?:\.html)?', re.IGNORECASE)


def extract_platform_and_external_id(item):
    """Return `(platform, external_id, screen_name, url)` for an Item if it
    originates from Twitter/X, Pixiv, or Poipiku; otherwise None.
    """
    link = (getattr(item, 'link', None) or '').strip()
    source = (getattr(item, 'source', None) or '').strip().lower()
    artist = (getattr(item, 'artist', None) or '').strip()
    ext_id = getattr(item, 'external_id', None)

    m = _TWITTER_STATUS_RE.search(link)
    if m:
        screen = m.group(1)
        if screen.lower() == 'i':
            screen = artist
        return ('twitter', int(m.group(2)), screen or artist, link)
    if source in ('twitter_rt', 'twitter_bookmark', 'twitter_like') and ext_id is not None:
        tid = int(ext_id)
        url = link or (f'https://x.com/{artist}/status/{tid}' if artist else f'https://x.com/i/status/{tid}')
        return ('twitter', tid, artist, url)

    m = _PIXIV_ARTWORK_RE.search(link) or _PIXIV_ILLUST_RE.search(link)
    if m:
        return ('pixiv', int(m.group(1)), artist, link)
    if source == 'pixiv_bookmark' and ext_id is not None:
        pid = int(ext_id)
        url = link or f'https://www.pixiv.net/artworks/{pid}'
        return ('pixiv', pid, artist, url)

    m = _POIPIKU_ILLUST_RE.search(link)
    if m:
        return ('poipiku', int(m.group(1)), artist, link)
    if source == 'poipiku_bookmark' and ext_id is not None:
        pid = int(ext_id)
        url = link or f'https://poipiku.com/0/{pid}.html'
        return ('poipiku', pid, artist, url)

    return None


def mark_item_dismissed(item):
    """Record a permanent 'skipped' tombstone in SocialFetchQueueItem when the
    user deletes (or merges away) an Item, so future RT/bookmark/like scans and
    pollers treat its external_id as already known and never re-fetch or
    re-queue it.
    """
    info = extract_platform_and_external_id(item)
    if not info:
        return None
    platform, external_id, screen_name, url = info
    source = (getattr(item, 'source', None) or '').strip().lower()
    kind = 'like' if source == 'twitter_like' else 'bookmark'
    now = timezone.now()
    row, created = SocialFetchQueueItem.objects.get_or_create(
        platform=platform,
        external_id=external_id,
        defaults={
            'kind': kind,
            'screen_name': (screen_name or '')[:64],
            'url': (url or '')[:200],
            'status': 'skipped',
            'processed_at': now,
        },
    )
    if not created and row.status != 'skipped':
        row.status = 'skipped'
        row.processed_at = now
        row.save(update_fields=['status', 'processed_at'])
    return row


def is_external_id_dismissed(platform, external_id):
    """Return True if `(platform, external_id)` has a 'skipped' tombstone."""
    if external_id is None:
        return False
    try:
        eid = int(external_id)
    except (TypeError, ValueError):
        return False
    return SocialFetchQueueItem.objects.filter(
        platform=platform, external_id=eid, status='skipped',
    ).exists()


def next_pending(platform):
    """The next row to fetch: rows that have failed fewer times go first, so one
    broken item can't hold up the rest; within the same count, oldest first."""
    return (SocialFetchQueueItem.objects
            .filter(status='pending', platform=platform)
            .order_by('attempts', 'id')
            .first())


def record_fetch_result(row, ok):
    """Store the outcome of fetching `row`. Returns the new status."""
    row.processed_at = timezone.now()
    if ok:
        row.status = 'done'
    else:
        row.attempts += 1
        row.status = 'failed' if row.attempts >= MAX_ATTEMPTS else 'pending'
    row.save(update_fields=['status', 'processed_at', 'attempts'])
    return row.status
