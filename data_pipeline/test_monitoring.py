import json
import os
import sqlite3
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from contextlib import closing
from http.server import HTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from monitoring import serve
from scripts.metrics_snapshot import gpu, snapshot, stages, studio, write

ROOT = Path(__file__).resolve().parents[1]
LOG = [
    {"stage": k, "state": "done", "inferenceMs": ms}
    for k, ms in [("validate", 100), ("transcribe", 800), ("emotion", 100)]
] + [{"stage": "diarize", "state": "skipped"}]


class MonitoringTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "secret.db"
        with closing(sqlite3.connect(self.db)) as con:
            con.executescript("""
              CREATE TABLE calls(id, provenance, status, review_status, op_status, emo_status,
                  duration, stage_log, source, created_at);
              CREATE TABLE utterances(call_id, decision, review_decision, fu_conf, conflict_alert, fu_emotion, text, orig_text, review_emotion);
              INSERT INTO calls VALUES
                ('sensitive','real','ready','reviewed','compliant','unassessed',10,'[]','upload',1),
                ('other','real','ready','reviewed','violation','inconclusive',3,'[]','upload',2),
                ('demo','mock','ready','unreviewed','unassessed','unassessed',1,'[]','upload',3),
                ('job',NULL,'queued','unreviewed','unassessed','unassessed',0,'[]','upload',4);
              INSERT INTO utterances VALUES
                ('sensitive','AUTO_ACCEPT','corrected',0.8,1,'angry','private',NULL,'happy'),
                ('sensitive','ABSTAIN','corrected',0.4,NULL,'sad','private',NULL,'happy'),
                ('demo','AUTO_ACCEPT','confirmed',1,0,'sad','private',NULL,NULL);
            """)
            con.execute("UPDATE calls SET stage_log=? WHERE id='sensitive'", (json.dumps(LOG),))
            con.commit()

    def test_only_real_predictions_read_only_and_no_identifiers(self):
        before = self.db.read_bytes()
        with patch("scripts.metrics_snapshot.subprocess.run") as run:
            data = snapshot(self.db)
            run.assert_not_called()
        self.assertEqual(self.db.read_bytes(), before)
        for secret in ("sensitive", "secret.db", "demo", str(self.db.parent)):
            self.assertNotIn(secret, data)
        values = studio(self.db)
        expected = dict(
            jobs_queued=1,
            reviewed=1,
            backlog=1,
            auto_accept_ratio=0.5,
            conflict_ratio=1,
            correction_ratio=1,
            labels_checked=1,
            accepted_angry=1,
            accepted_sad=0,
            timed_calls=1,
            sample_calls=2,
            stage_rtf=0.1,
        )
        for k, v in expected.items():
            self.assertEqual(values[k], v)
        self.assertAlmostEqual(values["confidence_mean"], 0.6)
        self.assertNotIn("diarize_median_seconds", values)

    def test_absent_data_is_not_equivalent_to_zero(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("DELETE FROM calls")
            db.commit()
        data = studio(self.db)
        self.assertEqual(data["timed_calls"], 0)
        self.assertFalse(
            {"stage_rtf", "correction_ratio", "auto_accept_ratio", "confidence_mean"} & data.keys()
        )
        self.assertIn("isemo_db_up 0", snapshot(self.db.with_name("missing")))
        self.assertFalse(self.db.with_name("missing").exists())
        for bad in [
            "[]",
            "{}",
            "!",
            json.dumps(LOG + LOG),
            json.dumps([*LOG[:-1], dict(stage="diarize", state="done", endedAt=7)]),
        ]:
            self.assertIsNone(stages(bad))

    def test_dashboard_queries_match_exporter_and_local_only_configuration(self):
        with patch(
            "scripts.metrics_snapshot.subprocess.run", return_value=SimpleNamespace(stdout="21, 100, 1024\n")
        ):
            data = snapshot(self.db, 0)
        self.assertIn("isemo_gpu_busy_ratio 0.21", data)
        with patch("scripts.metrics_snapshot.subprocess.run", side_effect=FileNotFoundError()):
            self.assertEqual(gpu(2), {"gpu_up": 0})
        boards = list((ROOT / "monitoring/boards").glob("*.json"))
        self.assertEqual(len(boards), 4)
        for path in boards:
            for panel in json.loads(path.read_text())["panels"]:
                self.assertEqual(panel["datasource"]["uid"], "isemo-prom")
                for target in panel["targets"]:
                    expr = target["expr"]
                    if expr not in ('up{job="isemotalk"}', "isemo_diarize_median_seconds"):
                        self.assertIn("\n" + expr + " ", data)
        compose = (ROOT / "monitoring/compose.yaml").read_text()
        self.assertEqual(compose.count("ports:"), 1)
        self.assertIn("127.0.0.1:13001:3000", compose)
        self.assertNotIn("isemotalk.db", compose)

    def test_private_metrics_bridge_rejects_other_files_and_stale_gauges(self):
        folder = self.db.parent / "out"
        path = folder / "metrics"
        write(snapshot(self.db), folder)
        self.assertEqual(path.stat().st_mode & 0o077, 0)
        with patch.object(serve, "SOURCE", path), HTTPServer(("127.0.0.1", 0), serve.Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}"
                client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with client.open(url + "/metrics", timeout=3) as response:
                    self.assertEqual(response.read(), path.read_bytes())
                    self.assertIn("version=0.0.4", response.headers["Content-Type"])
                os.utime(path, (time.time() - 91,) * 2)
                for route, code in [("/secret.db", 404), ("/metrics", 503)]:
                    with self.assertRaises(urllib.error.HTTPError) as exc:
                        client.open(url + route, timeout=3)
                    self.assertEqual(exc.exception.code, code)
                    exc.exception.close()
            finally:
                server.shutdown()
                thread.join()
