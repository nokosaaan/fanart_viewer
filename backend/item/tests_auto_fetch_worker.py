import tempfile
from pathlib import Path
from unittest.mock import MagicMock, patch

from django.test import TestCase
from rest_framework.test import APIClient

from item import auto_fetch_worker
from item.models import Item, PreviewImage
from security.token_utils import make_token


class AutoFetchWorkerTestCase(TestCase):
    def setUp(self):
        self.client = APIClient()
        token = make_token('admin')
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        self._tmpdir = tempfile.TemporaryDirectory()
        self._cfg_path = Path(self._tmpdir.name) / 'auto_fetch_worker.json'
        self._cfg_patcher = patch.object(auto_fetch_worker, '_config_path', return_value=self._cfg_path)
        self._cfg_patcher.start()
        # Reset worker in-memory state for test isolation
        auto_fetch_worker.update_settings(enabled=False, reset_failed=True)
        auto_fetch_worker._config_loaded = False
        auto_fetch_worker._processed_count = 0
        auto_fetch_worker._saved_count = 0

    def tearDown(self):
        auto_fetch_worker.update_settings(enabled=False, reset_failed=True)
        self._cfg_patcher.stop()
        self._tmpdir.cleanup()

    def test_resolve_fetch_method_by_domain(self):
        self.assertEqual(auto_fetch_worker.resolve_fetch_method('https://www.pixiv.net/artworks/12345'), 'playwright')
        self.assertEqual(auto_fetch_worker.resolve_fetch_method('https://pixiv.net/en/artworks/12345'), 'playwright')
        self.assertEqual(auto_fetch_worker.resolve_fetch_method('https://i.pximg.net/img-original/img/a.png'), 'playwright')
        self.assertEqual(auto_fetch_worker.resolve_fetch_method('https://poipiku.com/1234/5678.html'), 'playwright')
        self.assertIsNone(auto_fetch_worker.resolve_fetch_method('https://x.com/user/status/999'))
        self.assertIsNone(auto_fetch_worker.resolve_fetch_method('https://twitter.com/user/status/999'))
        self.assertEqual(auto_fetch_worker.resolve_fetch_method('https://danbooru.donmai.us/posts/12345'), 'gallerydl')
        self.assertEqual(auto_fetch_worker.resolve_fetch_method('https://bsky.app/profile/a/post/123'), 'gallerydl')

    def test_process_one_item_routes_methods_and_tracks_failures(self):
        pix = Item.objects.create(external_id=101, source='pixiv_bookmark', link='https://www.pixiv.net/artworks/101')
        poi = Item.objects.create(external_id=102, source='poipiku_bookmark', link='https://poipiku.com/1/102.html')
        tw = Item.objects.create(external_id=103, source='twitter_rt', link='https://x.com/u/status/103')
        other = Item.objects.create(external_id=104, source='manual', link='https://danbooru.donmai.us/posts/104')

        calls = []

        def fake_fetch(item_id, payload):
            calls.append((item_id, dict(payload)))
            resp = MagicMock()
            if item_id == other.pk:
                resp.status_code = 422
                resp.data = {'detail': 'not found'}
                return resp
            PreviewImage.objects.create(item_id=item_id, order=0, data=b'img', content_type='image/jpeg')
            resp.status_code = 200
            resp.data = {'status': 'saved'}
            return resp

        with patch('item.views._call_fetch_and_save_preview', side_effect=fake_fetch):
            self.assertTrue(auto_fetch_worker._process_one_item())
            self.assertTrue(auto_fetch_worker._process_one_item())
            self.assertTrue(auto_fetch_worker._process_one_item())
            self.assertTrue(auto_fetch_worker._process_one_item())
            # All 4 processed (3 saved, 1 failed); next call finds nothing pending
            self.assertFalse(auto_fetch_worker._process_one_item())

        self.assertEqual(calls, [
            (other.pk, {'url': other.link, 'force_method': 'gallerydl'}),
            (tw.pk, {'url': tw.link}),
            (poi.pk, {'url': poi.link, 'force_method': 'playwright'}),
            (pix.pk, {'url': pix.link, 'force_method': 'playwright'}),
        ])
        st = auto_fetch_worker.get_status()
        self.assertEqual(st['saved_count'], 3)
        self.assertEqual(st['failed_count'], 1)
        self.assertEqual(st['pending_count'], 0)

        # Resetting failed puts `other` back into pending
        st2 = auto_fetch_worker.update_settings(reset_failed=True)
        self.assertEqual(st2['failed_count'], 0)
        self.assertEqual(st2['pending_count'], 1)

    def test_auto_fetch_worker_api_toggle(self):
        r0 = self.client.get('/api/items/auto_fetch_worker/')
        self.assertEqual(r0.status_code, 200)
        self.assertFalse(r0.json()['enabled'])

        with patch.object(auto_fetch_worker, '_ensure_thread_running_locked') as mock_start:
            r1 = self.client.post('/api/items/auto_fetch_worker/', {'enabled': True}, format='json')
            self.assertEqual(r1.status_code, 200)
            self.assertTrue(r1.json()['enabled'])
            mock_start.assert_called_once()

        r2 = self.client.post('/api/items/auto_fetch_worker/', {'enabled': False}, format='json')
        self.assertEqual(r2.status_code, 200)
        self.assertFalse(r2.json()['enabled'])

    def test_background_resident_mode_and_shutdown_callback(self):
        self.assertFalse(auto_fetch_worker.is_background_resident_enabled())

        r1 = self.client.post(
            '/api/items/auto_fetch_worker/',
            {'keep_running_in_background': True},
            format='json',
        )
        self.assertEqual(r1.status_code, 200)
        self.assertTrue(r1.json()['keep_running_in_background'])
        self.assertTrue(auto_fetch_worker.is_background_resident_enabled())

        # Verify persistence across config reload
        auto_fetch_worker._config_loaded = False
        self.assertTrue(auto_fetch_worker.is_background_resident_enabled())

        called = []
        auto_fetch_worker.register_shutdown_callback(lambda: called.append(True))
        try:
            r2 = self.client.post(
                '/api/items/auto_fetch_worker/',
                {'keep_running_in_background': False, 'shutdown': True},
                format='json',
            )
            self.assertEqual(r2.status_code, 200)
            self.assertFalse(r2.json()['keep_running_in_background'])
            self.assertTrue(r2.json()['shutdown_requested'])
        finally:
            auto_fetch_worker.register_shutdown_callback(None)

    def test_call_fetch_and_save_preview_uses_querydict_without_attribute_error(self):
        """Regression test: _call_fetch_and_save_preview must not crash in
        ItemViewSet.get_queryset() with AttributeError ('dict' has no getlist).
        """
        from item.views import _call_fetch_and_save_preview

        it = Item.objects.create(external_id=999, source='twitter_bookmark', link='https://x.com/u/status/999')
        with patch('item.views.validate_url'), \
             patch('item.views._fetch_image_via_requests', return_value=(b'\xff\xd8\xff' + b'0' * 15000, 'image/jpeg')), \
             patch('item.views.optimize_image_data', side_effect=lambda b, ct: (b, ct)):
            resp = _call_fetch_and_save_preview(it.pk, {'url': it.link})
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(it.preview_images.exists())
