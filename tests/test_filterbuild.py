import os
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import filterbuild


class FetchTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = os.path.join(self.dir.name, "easylist.txt")

    def fetch(self, force=False, **kw):
        with mock.patch("filterbuild.urllib.request.urlopen", **kw) as op:
            return filterbuild.fetch(["easylist"], self.dir.name, 3600, force, "test"), op

    def write(self, age=0):
        with open(self.path, "w") as f:
            f.write("! old\n||ads.example^\n")
        os.utime(self.path, (time.time() - age,) * 2)

    def test_fresh_copy_is_not_downloaded(self):
        self.write()
        (texts, failed), op = self.fetch()
        self.assertEqual((len(texts), failed, op.called), (1, [], False))

    def test_old_copy_is_used_when_the_download_fails(self):
        self.write(age=7200)
        (texts, failed), op = self.fetch(side_effect=OSError("offline"))
        self.assertTrue(op.called)
        self.assertIn("ads.example", texts[0])
        self.assertEqual(failed, ["EasyList"])

    def test_nothing_at_all(self):
        (texts, failed), _ = self.fetch(side_effect=OSError("offline"))
        self.assertEqual((texts, failed), ([], ["EasyList"]))

    def test_a_page_that_is_not_a_list_is_refused(self):
        self.write(age=7200)
        resp = mock.MagicMock()
        resp.__enter__.return_value.read.return_value = b"<html>Sign in to the Wi-Fi</html>" + b" " * 60
        (texts, failed), _ = self.fetch(return_value=resp)
        self.assertIn("ads.example", texts[0])
        self.assertEqual(failed, ["EasyList"])

    def test_half_written_filters_are_removed(self):
        for n in ("ContentRuleList-mine", "ContentRuleList-x1y2z3", "other"):
            open(os.path.join(self.dir.name, n), "w").close()
        filterbuild.drop_partials(self.dir.name, "mine")
        self.assertEqual(sorted(os.listdir(self.dir.name)), ["ContentRuleList-mine", "other"])


if __name__ == "__main__":
    unittest.main()
