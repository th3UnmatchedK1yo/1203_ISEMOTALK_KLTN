import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import p2_ops


class OpsTests(unittest.TestCase):
    def test_only_pinned_cpu_target_and_never_live(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for n in range(1, 6):
                p = root / str(n)
                (p / "cwd/scripts").mkdir(parents=True)
                (p / "cwd/scripts/p3_batch.py").write_bytes(b"old" if n != 3 else b"changed")
                args = p2_ops.CPU_ARGS.copy()
                if n == 4:
                    args[-2] = b"cached"
                if n == 5:
                    args = [b"-m", b"uvicorn", b"app.main:app"]
                (p / "cmdline").write_bytes(b"\0".join([b"python", *args, b""]))
                (p / "environ").write_bytes(
                    b"CUDA_VISIBLE_DEVICES=0\0" if n == 2 else b"CUDA_VISIBLE_DEVICES=\0"
                )
            opened = []

            def open_fd(pid):
                opened.append(pid)
                return os.open(os.devnull, os.O_RDONLY)

            with (
                patch.object(p2_ops, "OLD", hashlib.sha256(b"old").hexdigest()),
                patch.object(os, "pidfd_open", side_effect=open_fd, create=True),
                patch.object(p2_ops.signal, "pidfd_send_signal", create=True) as send,
            ):
                p2_ops.stop_cpu(root)
                self.assertCountEqual(opened, [1, 2, 3])
                send.assert_called_once()
                (root / "1/cmdline").write_bytes(b"")
                p2_ops.stop_cpu(root)
                send.assert_called_once()
