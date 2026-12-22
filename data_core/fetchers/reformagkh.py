from __future__ import annotations

import re
import time
from typing import Any

import requests
from bs4 import BeautifulSoup

from data_core.config import offline, read_json_cache, write_json_cache
from data_core.fusion.buildings import normalize_house

UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36"}


def in_service_region(building):
    city = building.get("tags", {}).get("addr:city", "").lower()
    lat, lon = building.get("centroid_wgs", (0, 0))
    return city in {"москва", "moscow"} or (not city and 55.57 < lat < 55.92 and 37.34 < lon < 37.86)


def _normalize_street(s: str) -> str:
    s = re.sub(
        r"\b(улица|ул\.?|проезд|пр-д|переулок|пер\.?|бульвар|б-р|шоссе|ш\.?|проспект|пр-т)\b",
        "",
        s,
        flags=re.I,
    )
    return " ".join(s.split()).strip()


def _normalize_hn(hn: str) -> tuple[str, str | None, str | None]:
    hn = normalize_house(hn)
    match = re.fullmatch(r"(\d+(?:/\d+)?[а-яa-z]?)(?:к(\d+[а-я]?))?(?:с(\d+[а-я]?))?", hn)
    if not match:
        return hn, None, None
    num, k, s = match.groups()
    return num, k, s


def _match_addr_text(text: str, street_core: str, hn: str, city: str = "москва") -> bool:
    t = text.lower()
    if city not in t or street_core.lower() not in t:
        return False
    num, k, s = _normalize_hn(hn)
    if not re.search(rf"д\.\s*{re.escape(num)}(?:\b|[^0-9а-я])", t):
        return False
    if k:
        if not re.search(rf"к\.\s*{re.escape(k)}(?:\b|[^0-9])", t):
            return False
    elif re.search(r"\bк\.\s*\d+", t):
        return False
    if s:
        if not re.search(rf"стр\.\s*{re.escape(s)}(?:\b|[^0-9])", t):
            return False
    elif re.search(r"\bстр\.\s*\d+", t):
        return False
    return True


def _parse_int_val(v: str | None) -> int | None:
    if not v:
        return None
    m = re.search(r"\d+", v.replace(" ", ""))
    return int(m.group(0)) if m else None


def fetch_house_passport(
    street: str,
    housenumber: str,
    session: requests.Session | None = None,
) -> dict[str, Any] | None:
    """Queries reformagkh.ru (АИС ППК ФРТ) with disk caching for a Moscow residential building."""
    cache_key = f"msk|{street.strip().lower()}|{housenumber.strip().lower()}"
    cached = read_json_cache("reformagkh", cache_key)
    if cached is not None:
        return cached if cached.get("found") else None

    if offline():
        return None
    st_core = _normalize_street(street)
    num, k, s = _normalize_hn(housenumber)
    q = f"{st_core} {num}"
    if k:
        q += f" к {k}"
    if s:
        q += f" стр {s}"

    sess = session or requests.Session()
    try:
        r = sess.get(
            "https://www.reformagkh.ru/search/houses",
            params={"query": q},
            headers=UA,
            timeout=12,
        )
        if r.status_code != 200:
            return None

        soup = BeautifulSoup(r.text, "lxml")
        matched_href = None
        matched_text = None
        for a in soup.select("table a[href*='/myhouse/profile/passport/']"):
            txt = a.get_text(" ", strip=True)
            if _match_addr_text(txt, st_core, housenumber):
                matched_href = a["href"]
                matched_text = txt
                break

        if not matched_href:
            write_json_cache("reformagkh", cache_key, {"found": False})
            return None

        url = "https://www.reformagkh.ru" + matched_href
        r2 = sess.get(url, headers=UA, timeout=15)
        if r2.status_code != 200:
            return None

        soup2 = BeautifulSoup(r2.text, "lxml")
        info: dict[str, Any] = {
            "found": True,
            "url": url,
            "matched_addr": matched_text,
            "year": None,
            "series": None,
            "floors": None,
            "entrances_count": None,
            "wall_material": None,
            "house_type": None,
        }
        for tr in soup2.select("tr"):
            tds = [td.get_text(" ", strip=True) for td in tr.find_all(["td", "th"])]
            if len(tds) < 2:
                continue
            key, val = tds[0], tds[1]
            if not val or val.lower() in ("не заполнено", "нет данных", "-"):
                continue
            if key.startswith("Год постройки:"):
                info["year"] = _parse_int_val(val)
            elif key.startswith("Серия, тип постройки"):
                info["series"] = val
            elif key.startswith("Количество этажей"):
                info["floors"] = _parse_int_val(val)
            elif key.startswith("Количество подъездов"):
                info["entrances_count"] = _parse_int_val(val)
            elif key.startswith("Материал несущих стен"):
                info["wall_material"] = val
            elif key.startswith("Тип дома:"):
                info["house_type"] = val

        write_json_cache("reformagkh", cache_key, info)
        time.sleep(0.12)
        return info
    except Exception as exc:
        return None
