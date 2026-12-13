# app/clients/product_client.py
import os

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

PRODUCT_SERVICE_URL = os.getenv("PRODUCT_SERVICE_URL", "http://localhost:3000").rstrip("/")


class ProductServiceUnavailable(Exception):
    """product-service tidak bisa dihubungi atau sedang bermasalah."""


# Satu sesi dipakai bersama supaya koneksi bisa dipakai ulang.
# total=1 berarti satu pengulangan, jadi paling banyak dua percobaan.
_retry = Retry(
    total=1,
    backoff_factor=0.1,
    backoff_jitter=0.1,
    status_forcelist=[408, 429, 502, 503, 504],
    allowed_methods=["GET"],
    respect_retry_after_header=True,
    raise_on_status=False,
)

_adapter = HTTPAdapter(max_retries=_retry)
_session = requests.Session()
_session.mount("http://", _adapter)
_session.mount("https://", _adapter)


def product_exists(product_id: str | int) -> bool:
    """Mengembalikan True jika produk ada, False jika 404; error lain memicu ProductServiceUnavailable."""
    try:
        response = _session.get(
            f"{PRODUCT_SERVICE_URL}/products/{product_id}",
            timeout=1,
        )
    except requests.RequestException as exc:
        raise ProductServiceUnavailable("product-service tidak menjawab") from exc

    if response.status_code == 200:
        return True
    if response.status_code == 404:
        return False

    raise ProductServiceUnavailable(
        f"product-service menjawab {response.status_code}"
    )   