"""Uploaded files may be embedded by our own frontend (PDF preview); nothing else may be framed."""

import unittest

from fastapi import FastAPI
from fastapi.responses import PlainTextResponse
from fastapi.testclient import TestClient

from app.core.middleware import SecurityHeadersMiddleware


def make_client() -> TestClient:
    app = FastAPI()
    app.add_middleware(
        SecurityHeadersMiddleware,
        debug=True,
        frame_origins=["https://portal.example.com", "https://*.vercel.app", "*"],
    )

    @app.get("/api/v1/uploads/{key}")
    def upload(key: str):
        return PlainTextResponse("%PDF", media_type="application/pdf")

    @app.get("/api/v1/applications/1")
    def api_route():
        return {"ok": True}

    return TestClient(app)


class UploadFramingTest(unittest.TestCase):
    def test_uploads_can_be_framed_by_frontend_only(self):
        res = make_client().get("/api/v1/uploads/receipt.pdf")
        self.assertNotIn("x-frame-options", res.headers)
        csp = res.headers["content-security-policy"]
        self.assertEqual(csp, "frame-ancestors 'self' https://portal.example.com https://*.vercel.app;")
        self.assertEqual(res.headers["x-content-type-options"], "nosniff")

    def test_other_responses_stay_unframeable(self):
        res = make_client().get("/api/v1/applications/1")
        self.assertEqual(res.headers["x-frame-options"], "DENY")
        self.assertIn("frame-ancestors 'none'", res.headers["content-security-policy"])


if __name__ == "__main__":
    unittest.main()
