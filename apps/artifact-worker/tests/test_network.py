from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

from src.contracts import UploadedArtifact, UploadTarget
from src.network import ArtifactJobClosedError, complete_job, upload_artifact


class ArtifactNetworkTest(unittest.TestCase):
    def test_does_not_retry_an_ambiguous_output_upload(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            artifact = Path(directory) / "report.pdf"
            artifact.write_bytes(b"artifact")
            target = UploadTarget(
                filename="report.pdf",
                format="pdf",
                media_type="application/pdf",
                upload_url="https://example.com/upload",
            )
            request = httpx.Request("POST", "https://example.com/upload")
            with patch(
                "src.network.httpx.request",
                side_effect=httpx.ConnectError("connection lost", request=request),
            ) as request_mock:
                with self.assertRaisesRegex(
                    RuntimeError, "Artifact network operation failed"
                ):
                    upload_artifact(target, artifact)

            request_mock.assert_called_once()

    def test_closed_job_callback_is_terminal(self) -> None:
        request = httpx.Request("POST", "https://example.com/callback")
        response = httpx.Response(409, request=request)
        output = UploadedArtifact(
            filename="report.pdf",
            media_type="application/pdf",
            sha256="0" * 64,
            size_bytes=8,
            storage_id="storage-id",
        )
        with patch("src.network.httpx.request", return_value=response) as mock:
            with self.assertRaises(ArtifactJobClosedError):
                complete_job(
                    "https://example.com/callback",
                    "t" * 32,
                    "job-id",
                    [output],
                    "s" * 32,
                )

        mock.assert_called_once()


if __name__ == "__main__":
    unittest.main()
