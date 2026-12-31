"""Keeps a local copy of the filament range currently listed in the Bambu Lab online store.

The store has no public API, but every product page carries schema.org data meant for search
engines: one entry per color and packaging, with price and availability. Only pages the store's
robots.txt allows are read, and slowly: one page per minute, each page at most once a day unless
a user asks for it. The store answers faster clients with HTTP 429, in which case syncing pauses for several hours and
the previously stored data keeps being served.
"""

import asyncio
import datetime
import json
import logging
import os
import re
from enum import Enum

import httpx
from pydantic import BaseModel, Field
from scheduler.asyncio.scheduler import Scheduler

from spoolman import filecache
from spoolman.externaldb import ExternalFilament, get_filaments_by_manufacturer

logger = logging.getLogger(__name__)

CACHE_FILE = "bambu_store.json"
MANUFACTURER = "Bambu Lab"
STEP_INTERVAL = datetime.timedelta(minutes=1)
MAX_AGE = datetime.timedelta(hours=24)
BLOCKED_PAUSE = datetime.timedelta(hours=6)
ERROR_PAUSE = datetime.timedelta(hours=1)
# For pages users ask for: how old a page has to be to be read again, and the time between two pages.
REFRESH_MIN_AGE = datetime.timedelta(minutes=1)
REFRESH_SPACING = datetime.timedelta(seconds=5)

# Filament products by their page name. The store's sitemap lists well over a thousand products,
# nearly all of them spare parts, so they have to be told apart without opening each page.
_SLUG = re.compile(r"^(pla|petg|pet|abs|asa|tpu|pc|pa6?|paht|ppa|pps|pva|support-for)(-|$)")
_NOT_FILAMENT = re.compile(r"module|pack|trial|bundle|lithophane|cmykw")
_SITEMAP_PRODUCT = re.compile(r"<loc>[^<]*/products/([a-z0-9-]+)</loc>")
_PAGE_DATA = re.compile(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)</script>', re.DOTALL)
# The color part of "PLA Basic - Jade White (10100) / Refill / 1kg". It isn't always the first one.
_COLOR = re.compile(r"^(?P<name>.+?)\s*\((?P<code>\d{5})\)$")
_WEIGHT = re.compile(r"(\d+(?:\.\d+)?)\s*(kg|g)\b", re.IGNORECASE)

# Product line words that the external filament database leaves out of its names.
_OPTIONAL_WORDS = {"basic", "gradient", "marble", "metal", "multi", "color"}


class Packaging(Enum):
    REFILL = "refill"
    SPOOL = "spool"


class StoreVariant(BaseModel):
    packaging: Packaging = Field(description="Whether the filament is sold as a refill or on a spool.")
    weight: float | None = Field(None, description="Net filament weight in grams.", examples=[1000])
    price: float | None = Field(None, description="Current price.", examples=[16.99])
    currency: str | None = Field(None, description="Currency of the price.", examples=["EUR"])
    available: bool = Field(description="Whether the store has it in stock.")
    url: str = Field(description="Store page of this variant.")


class StoreColor(BaseModel):
    code: str = Field(description="Bambu Lab's five-digit color code.", examples=["10101"])
    name: str = Field(description="Color name.", examples=["Black"])
    line: str | None = Field(
        None,
        description="Product line, if one product covers several.",
        examples=["TPU 90A"],
    )
    material: str | None = Field(None, description="Material according to the external filament database.")
    external_name: str | None = Field(None, description="Name in the external filament database.")
    external_ids: list[str] = Field(
        default_factory=list,
        description="Matching IDs in the external filament database, one per net weight.",
    )
    color_hexes: list[str] = Field(default_factory=list, description="Colors in hex format, if known.")
    multi_color_direction: str | None = Field(None, description="Direction of multi-color filaments.")
    variants: list[StoreVariant]


class StoreProduct(BaseModel):
    slug: str = Field(description="Name of the product's store page.", examples=["pla-basic-filament"])
    name: str = Field(description="Product name.", examples=["PLA Basic"])
    # Missing in data stored before this field existed, until the page is read again.
    product_id: str | None = Field(None, description="The store's own ID of this product.")
    url: str = Field(description="Store page of this product.")
    fetched: datetime.datetime = Field(description="When this product was last read from the store.")
    colors: list[StoreColor]


class StoreCatalog(BaseModel):
    enabled: bool = Field(description="Whether syncing with the store is turned on.")
    pending: int = Field(description="Number of products that have not been read from the store yet.")
    paused_until: datetime.datetime | None = Field(
        None,
        description="Set while syncing is paused because the store asked for fewer requests.",
    )
    products: list[StoreProduct]


class _State(BaseModel):
    """What is stored on disk."""

    store_url: str = ""
    slugs: list[str] = []
    slugs_fetched: datetime.datetime | None = None
    paused_until: datetime.datetime | None = None
    # Time of the last attempt per page, so a page without filament data isn't retried every minute.
    attempts: dict[str, datetime.datetime] = {}
    products: dict[str, StoreProduct] = {}


class StoreBlockedError(Exception):
    """The store refused to answer, because of too many requests or a browser check."""


class UnknownProductError(Exception):
    """The product isn't in the store's list of filaments."""


class RefreshError(Exception):
    """A product page could not be read or understood."""


# Held from loading the state until it is saved, so that two readers can't undo each other's work.
_lock = asyncio.Lock()


def get_store_url() -> str:
    """Get the store's address from environment variables. Empty means the feature is off."""
    return os.getenv("BAMBU_STORE_URL", "").strip().rstrip("/")


def parse_sitemap(text: str) -> list[str]:
    """Get the page names of all filament products from the store's product sitemap."""
    slugs = dict.fromkeys(_SITEMAP_PRODUCT.findall(text))
    return [s for s in slugs if _SLUG.search(s) and not _NOT_FILAMENT.search(s)]


def _find_product_group(html: str) -> dict | None:
    """Find the schema.org ProductGroup, which the page carries inside its JavaScript data."""
    data = "".join(json.loads(f'"{chunk}"') for chunk in _PAGE_DATA.findall(html))
    marker = re.search(r'"@type":\s*"ProductGroup"', data)
    if marker is None:
        return None
    # The descriptions may contain raw line breaks, hence strict=False.
    group, _ = json.JSONDecoder(strict=False).raw_decode(data[data.rindex("{", 0, marker.start()) :])
    return group


def _parse_weight(text: str) -> float | None:
    match = _WEIGHT.search(text)
    if match is None:
        return None
    return float(match[1]) * (1000 if match[2].lower() == "kg" else 1)


def parse_product(slug: str, html: str, store_url: str) -> StoreProduct | None:
    """Parse a product page. Returns None if the page doesn't describe a colored filament."""
    group = _find_product_group(html)
    if group is None:
        return None
    name = group["name"].strip()
    colors: dict[str, StoreColor] = {}
    for item in group.get("hasVariant", []):
        # Only separators have spaces around them, "Rose Beige/Flesh" is one color.
        parts = re.split(r"\s+/\s+", item["name"].removeprefix(group["name"]).lstrip(" -").strip())
        match = next(filter(None, map(_COLOR.match, parts)), None)
        if match is None:
            continue
        rest = " ".join(part for part in parts if part != match[0])
        offer = item.get("offers", {})
        color = colors.setdefault(match["code"], StoreColor(code=match["code"], name=match["name"], variants=[]))
        # "TPU 85A / TPU 90A" sells both on one page and names the actual one per variant.
        color.line = next((part for part in parts if part in name.split(" / ") and part != name), None)
        color.variants.append(
            StoreVariant(
                packaging=Packaging.REFILL if "refill" in rest.lower() else Packaging.SPOOL,
                weight=_parse_weight(rest),
                price=offer.get("price"),
                currency=offer.get("priceCurrency"),
                available=str(offer.get("availability", "")).endswith("/InStock"),
                # Built here rather than taken from the page, so it always points at the configured store.
                url=f"{store_url}/products/{slug}?id={item['sku']}",
            ),
        )
    if not colors:
        return None
    return StoreProduct(
        slug=slug,
        name=name,
        product_id=group.get("productGroupID"),
        url=f"{store_url}/products/{slug}",
        fetched=_now(),
        colors=list(colors.values()),
    )


def _words(text: str) -> set[str]:
    # "Silk Aurora Purple (Blue-Purple)" and "Aurora Purple" are the same color.
    text = re.sub(r"\(.*?\)", "", text.lower()).replace("grey", "gray")
    return set(re.findall(r"[a-z0-9]+\+?", text))


def match_external(product: str, color: str, filaments: list[ExternalFilament]) -> list[ExternalFilament]:
    """Find a store color in the external filament database. One color can have several net weights.

    Both name the same words but split them differently: the store's "PLA Matte" + "Charcoal" is
    material "PLA" with the name "Matte Charcoal" in the database, "ASA Aero" + "White" is "White Aero".
    So the words have to agree, except for the product line words the database leaves out.
    """
    allowed = _words(product) | _words(color)
    required = (_words(product) - _OPTIONAL_WORDS) | _words(color)
    return [f for f in filaments if required <= _words(f"{f.material.replace('+', ' ')} {f.name}") <= allowed]


def _now() -> datetime.datetime:
    return datetime.datetime.now(tz=datetime.timezone.utc)


def _load_state() -> _State:
    path = filecache.get_file(CACHE_FILE)
    if not path.exists():
        return _State(store_url=get_store_url())
    try:
        state = _State.model_validate_json(path.read_bytes())
    except ValueError:
        logger.warning("Ignoring the unreadable Bambu store cache %s.", path)
        return _State(store_url=get_store_url())
    if state.store_url != get_store_url():
        return _State(store_url=get_store_url())
    return state


def _save_state(state: _State) -> None:
    filecache.update_file(CACHE_FILE, state.model_dump_json().encode())


def get_catalog() -> StoreCatalog:
    """Get the stored range, with colors looked up in the external filament database."""
    if not get_store_url():
        return StoreCatalog(enabled=False, pending=0, products=[])
    state = _load_state()
    filaments = get_filaments_by_manufacturer(MANUFACTURER)
    products = [state.products[slug] for slug in state.slugs if slug in state.products]
    for product in products:
        for color in product.colors:
            matches = match_external(color.line or product.name, color.name, filaments)
            if not matches:
                continue
            first = matches[0]
            color.material = first.material
            color.external_name = first.name
            color.external_ids = [f.id for f in matches]
            color.color_hexes = first.color_hexes or ([first.color_hex] if first.color_hex else [])
            if first.multi_color_direction is not None:
                color.multi_color_direction = first.multi_color_direction.value
    return StoreCatalog(
        enabled=True,
        pending=sum(1 for slug in state.slugs if slug not in state.attempts),
        paused_until=state.paused_until if state.paused_until and state.paused_until > _now() else None,
        products=products,
    )


async def _download(url: str) -> str:
    async with httpx.AsyncClient(follow_redirects=True, timeout=30, headers={"User-Agent": "Spoolman"}) as client:
        response = await client.get(url)
    if response.status_code in {403, 429, 503}:
        raise StoreBlockedError(f"HTTP {response.status_code}")
    response.raise_for_status()
    return response.text


def _is_due(last: datetime.datetime | None, now: datetime.datetime) -> bool:
    return last is None or now - last >= MAX_AGE


def _next_page(state: _State, now: datetime.datetime) -> str | None:
    """Get the product page that has waited the longest, or None if all are recent enough."""
    due = [s for s in state.slugs if _is_due(state.attempts.get(s), now)]
    oldest = datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)
    return min(due, key=lambda s: state.attempts.get(s, oldest), default=None)


async def _sync_product_list(state: _State, now: datetime.datetime) -> None:
    slugs = parse_sitemap(await _download(f"{state.store_url}/sitemap_products_1.xml"))
    state.slugs_fetched = now
    if not slugs:
        logger.warning("The Bambu store's product list contained no filaments, keeping the previous one.")
        return
    state.slugs = slugs
    state.products = {s: p for s, p in state.products.items() if s in slugs}
    state.attempts = {s: a for s, a in state.attempts.items() if s in slugs}


async def _sync_product(state: _State, slug: str, now: datetime.datetime) -> bool:
    """Read a product page. Returns False if it has no filament data."""
    html = await _download(f"{state.store_url}/products/{slug}")
    # Set before parsing, so a page that can't be read isn't tried again until tomorrow.
    state.attempts[slug] = now
    product = parse_product(slug, html, state.store_url)
    if product is None:
        logger.info("No filament data on the Bambu store page %s.", slug)
        return False
    state.products[slug] = product
    return True


async def refresh_product(slug: str) -> None:
    """Read one product page now, because a user asked for it.

    Does nothing while syncing is paused or if the page was read a moment ago.

    Raises:
        UnknownProductError: If the store doesn't list this product.
        RefreshError: If the page could not be read. The stored data is kept.

    """
    async with _lock:
        state = _load_state()
        if slug not in state.slugs:
            raise UnknownProductError(slug)
        now = _now()
        if state.paused_until is not None and state.paused_until > now:
            return
        last = state.attempts.get(slug)
        if last is not None and slug in state.products and now - last < REFRESH_MIN_AGE:
            return
        since_any = now - max(state.attempts.values(), default=now - REFRESH_SPACING)
        if since_any < REFRESH_SPACING:
            await asyncio.sleep((REFRESH_SPACING - since_any).total_seconds())
        now = _now()
        try:
            found = await _sync_product(state, slug, now)
        except StoreBlockedError as exc:
            state.paused_until = now + BLOCKED_PAUSE
            logger.warning("The Bambu store refused a request (%s). Pausing until %s.", exc, state.paused_until)
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            logger.warning("Failed to refresh the Bambu store page %s: %r", slug, exc)
            # Counts as an attempt too, or repeated clicks would not be spaced out.
            state.attempts[slug] = now
            _save_state(state)
            raise RefreshError(slug) from exc
        _save_state(state)
        if state.paused_until is None and not found:
            raise RefreshError(slug)


async def sync_step() -> None:
    """Read at most one page from the store: the product list or the product waiting the longest."""
    async with _lock:
        await _sync_step()


async def _sync_step() -> None:
    state = _load_state()
    now = _now()
    if state.paused_until is not None and state.paused_until > now:
        return
    state.paused_until = None

    list_due = _is_due(state.slugs_fetched, now)
    slug = None if list_due else _next_page(state, now)
    try:
        if list_due:
            await _sync_product_list(state, now)
        elif slug is not None:
            await _sync_product(state, slug, now)
        else:
            return
    except StoreBlockedError as exc:
        state.paused_until = now + BLOCKED_PAUSE
        logger.warning("The Bambu store refused a request (%s). Pausing until %s.", exc, state.paused_until)
    except httpx.HTTPStatusError as exc:
        # A single page that is gone must not hold up the others.
        logger.warning("Failed to read a Bambu store page: %s", exc)
        if slug is None:
            state.paused_until = now + ERROR_PAUSE
        else:
            state.attempts[slug] = now
    except httpx.HTTPError as exc:
        state.paused_until = now + ERROR_PAUSE
        logger.warning("Failed to reach the Bambu store: %r", exc)
    except (ValueError, KeyError) as exc:
        logger.warning("Failed to understand a Bambu store page: %r", exc)
    _save_state(state)


def schedule_tasks(scheduler: Scheduler) -> None:
    """Schedule syncing with the store, if it is turned on.

    Args:
        scheduler: The scheduler to use for scheduling tasks.

    """
    if not get_store_url():
        return
    logger.info("Scheduling Bambu store sync.")
    scheduler.cyclic(STEP_INTERVAL, sync_step)  # type: ignore[arg-type]
