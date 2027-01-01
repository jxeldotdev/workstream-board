"""Cloudflare's own local R2, for tests. It needs its packages once: npm ci --ignore-scripts --prefix tests/r2"""
import os
from pathlib import Path
import select
import subprocess
import unittest

from ..case import NODE, PACKAGES

HERE = Path(__file__).resolve().parent
READY = NODE is not None and all(p.exists() for p in (PACKAGES / "aws4fetch", HERE / "node_modules/miniflare"))
# On GitHub a missing package is a failure and not a skip.
needs_r2 = unittest.skipUnless(READY or os.environ.get("CI"), "R2 is not tested: packages are missing, so run npm ci --ignore-scripts && npm ci --ignore-scripts --prefix tests/r2")


class LocalR2:
    """One bucket, served over S3 on this computer. It has the same data and address after `stop` and `start`."""

    KEY = {"AWS_ACCESS_KEY_ID": "invented", "AWS_SECRET_ACCESS_KEY": "invented-secret"}

    def __init__(self, folder, bucket="trains"):
        self.folder, self.bucket = Path(folder), bucket
        self.port = 0  # the first start takes a free one
        self.server = None

    def start(self):
        self.folder.mkdir(parents=True, exist_ok=True)
        # Without the settings of the user, so that it meets no Cloudflare account.
        env = {k: v for k, v in os.environ.items() if not k.startswith(("AWS_", "CLOUDFLARE_", "CF_", "MINIFLARE_"))}
        with open(self.folder / "log", "a") as log:
            self.server = subprocess.Popen([NODE, HERE / "serve.js", self.folder / "data", self.bucket, str(self.port)], text=True,
                                           env={**env, "HOME": str(self.folder), **self.KEY}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log)
        ready, _, _ = select.select([self.server.stdout], [], [], 60)
        self.endpoint = self.server.stdout.readline().strip() if ready else ""
        if not self.endpoint:
            self.stop()
            raise RuntimeError(f"the local R2 does not start: {(self.folder / 'log').read_text()[-2000:]}")
        self.port = int(self.endpoint.split(":")[2].split("/")[0])

    def stop(self):
        """It stops when its input ends, so it also stops when the tests are killed."""
        if self.server is None:
            return
        try:
            self.server.communicate(timeout=20)
        except subprocess.TimeoutExpired:
            self.server.kill()
            self.server.communicate()
        self.server = None

    def address(self, folder):
        return f"s3://{self.bucket}/{folder}?region=auto&endpoint={self.endpoint}"
