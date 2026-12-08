"""TRM (tasa representativa del mercado COP/USD) del día, desde datos abiertos de la Superintendencia Financiera.

Solo se usa para PRESENTAR cifras en USD; el motor siempre calcula en COP. Si la fuente no responde,
se devuelve ``None`` y el frontend deja que el analista escriba la tasa a mano.
"""

from __future__ import annotations

import threading
import time
from typing import Callable, Optional

import httpx

TRM_URL = "https://www.datos.gov.co/resource/32sa-8pi3.json"
TRM_SOURCE = "Superintendencia Financiera de Colombia (datos.gov.co)"
CACHE_SECONDS = 6 * 3600
FAILURE_RETRY_SECONDS = 10 * 60

Fetcher = Callable[[], Optional[dict]]


def fetch_trm(timeout: float = 4.0) -> Optional[dict]:
    """Última TRM publicada: {"value": 3912.45, "date": "2026-12-08"} o None."""
    try:
        response = httpx.get(TRM_URL, params={"$limit": 1, "$order": "vigenciadesde DESC"}, timeout=timeout)
        response.raise_for_status()
        rows = response.json()
        if not rows:
            return None
        value = float(rows[0]["valor"])
        if not 500 <= value <= 20000:  # dato absurdo: mejor no usarlo
            return None
        return {"value": round(value, 2), "date": str(rows[0].get("vigenciadesde", ""))[:10]}
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return None


class TrmCache:
    def __init__(self, fetcher: Fetcher = fetch_trm):
        self._fetcher = fetcher
        self._lock = threading.Lock()
        self._value: Optional[dict] = None
        self._expires = 0.0

    def get(self) -> dict:
        with self._lock:
            now = time.time()
            if now >= self._expires:
                fresh = self._fetcher()
                if fresh is not None:
                    self._value = fresh
                    self._expires = now + CACHE_SECONDS
                else:
                    self._expires = now + FAILURE_RETRY_SECONDS
            if self._value is None:
                return {"value": None, "date": None, "source": TRM_SOURCE, "available": False}
            return {**self._value, "source": TRM_SOURCE, "available": True}
