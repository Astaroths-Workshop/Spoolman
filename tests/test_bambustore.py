"""Tests for reading the Bambu Lab store's filament range."""

import asyncio
import datetime
import json
from pathlib import Path

import anyio.lowlevel
import httpx
import pytest

from spoolman import bambustore, externaldb, filecache
from spoolman.bambustore import Packaging
from spoolman.externaldb import ExternalFilament

STORE = "https://store.example"


def variant(name: str, *, sku: str = "1", price: float = 16.99, stock: str = "InStock") -> dict:
    offer = {"price": price, "priceCurrency": "EUR", "availability": f"https://schema.org/{stock}"}
    return {"@type": "Product", "sku": sku, "name": name, "offers": offer}


def page(name: str, variants: list[dict]) -> str:
    group = {"@context": "https://schema.org/", "@type": "ProductGroup", "name": name, "hasVariant": variants}
    group["productGroupID"] = "77"
    # The page splits its data across several script tags, at arbitrary positions.
    data = '425:T619f,{"x":1}' + json.dumps(group, indent=1) + "426:[]"
    half = len(data) // 2
    chunks = (json.dumps(part)[1:-1] for part in (data[:half], data[half:]))
    return "".join(f'<script>self.__next_f.push([1,"{c}"])</script>' for c in chunks)


def external(name: str, material: str = "PLA", weight: int = 1000) -> ExternalFilament:
    return ExternalFilament(
        id=f"{material}_{name}_{weight}",
        manufacturer="Bambu Lab",
        name=name,
        material=material,
        density=1.24,
        weight=weight,
        diameter=1.75,
        color_hex="112233",
    )


def test_sitemap_keeps_only_filaments():
    slugs = ["pla-basic-filament", "pla-basic-pack-sale", "filament-buffer", "support-for-abs", "support-module"]
    slugs += ["tpu-feed-assist-module", "pc4-m6-pneumatic-connector", "pa6-cf", "pc-fr"]
    text = "".join(f"<url><loc>{STORE}/products/{s}</loc></url>" for s in slugs)
    assert bambustore.parse_sitemap(text) == ["pla-basic-filament", "support-for-abs", "pa6-cf", "pc-fr"]


def test_product_groups_packagings_by_color():
    html = page(
        "PLA Basic",
        [
            variant("PLA Basic - Black (10101) / Refill / 1kg", sku="1"),
            variant(
                "PLA Basic - Black (10101) / Filament with spool / 0.5 kg", sku="2", price=19.99, stock="OutOfStock"
            ),
            variant("PLA Basic - Refill / 1 kg / Lime(35500)", sku="3"),
            variant("PLA Basic - Filament with spool / 1kg*5", sku="4"),
        ],
    )
    product = bambustore.parse_product("pla-basic-filament", html, STORE)
    assert product is not None
    assert product.product_id == "77"
    assert [(c.code, c.name) for c in product.colors] == [("10101", "Black"), ("35500", "Lime")]
    assert product.colors[1].variants[0].packaging == Packaging.REFILL
    refill, spool = product.colors[0].variants
    assert (refill.packaging, refill.weight, refill.price, refill.available) == (Packaging.REFILL, 1000, 16.99, True)
    assert (spool.packaging, spool.weight, spool.price, spool.available) == (Packaging.SPOOL, 500, 19.99, False)
    assert spool.url == f"{STORE}/products/pla-basic-filament?id=2"


def test_product_covering_two_lines():
    name = "TPU 85A / TPU 90A"
    names = ("TPU 90A / 1 kg / Black (51103)", "TPU 85A / 1 kg / Rose Beige/Flesh(51201)")
    product = bambustore.parse_product("tpu", page(name, [variant(f"{name} - {n}") for n in names]), STORE)
    assert product is not None
    assert [(c.line, c.name) for c in product.colors] == [("TPU 90A", "Black"), ("TPU 85A", "Rose Beige/Flesh")]


@pytest.mark.parametrize("html", ["<title>Just a moment...</title>", page("Bundle", [variant("Bundle - 1kg*5")])])
def test_page_without_colors_is_no_product(html: str):
    assert bambustore.parse_product("pla", html, STORE) is None


@pytest.mark.parametrize(
    ("product", "color", "expected"),
    [
        ("PLA Basic", "Black", ["Black"]),
        ("PLA Matte", "Black", ["Matte Black"]),
        ("PLA Silk Multi-Color", "Aurora Purple", ["Silk Aurora Purple (Blue-Purple)"]),
        ("PLA Marble", "Red Granite", ["Red Granite"]),
        ("PLA Glow", "Glow Blue", ["Glow Blue"]),
        ("ASA Aero", "White", ["White Aero"]),
        ("PLA Wood", "Rosewood", ["Rosewood"]),
        ("PC FR", "Gray", ["FR Grey"]),
        ("PA6-CF", "Black", ["Black", "Black"]),
        # Not in the database: must not fall back to the plain PLA color.
        ("PLA Tough+", "Black", []),
    ],
)
def test_match_external(product: str, color: str, expected: list[str]):
    filaments = [
        *(
            external(n)
            for n in ("Black", "Matte Black", "Silk Aurora Purple (Blue-Purple)", "Red Granite", "Glow Blue")
        ),
        external("White Aero", "ASA"),
        external("White", "ASA"),
        external("Rosewood", "PLA+WOOD"),
        external("FR Grey", "PC"),
        external("Black", "PA6-CF", 500),
        external("Black", "PA6-CF", 1000),
    ]
    assert [f.name for f in bambustore.match_external(product, color, filaments)] == expected


class Store:
    """A stand-in for the store that records what was requested."""

    def __init__(self) -> None:  # noqa: D107
        self.requests: list[str] = []
        self.status: dict[str, int] = {}
        self.pages = {
            "/sitemap_products_1.xml": "".join(f"<loc>{STORE}/products/{s}</loc>" for s in ("pla-a", "pla-b")),
            "/products/pla-a": page("PLA A", [variant("PLA A - Red (10200) / Refill / 1kg")]),
            "/products/pla-b": page("PLA B", [variant("PLA B - Blue (10600) / Refill / 1kg")]),
        }

    async def answer(self, request: httpx.Request) -> httpx.Response:  # noqa: D102
        # Let others run meanwhile, as a real request would.
        await anyio.lowlevel.checkpoint()
        path = request.url.path
        self.requests.append(path)
        return httpx.Response(self.status.get(path, 200), text=self.pages[path])


@pytest.fixture
def store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Store:
    fake = Store()
    client = httpx.AsyncClient
    monkeypatch.setenv("BAMBU_STORE_URL", STORE + "/")
    monkeypatch.setattr(filecache, "get_cache_dir", lambda: tmp_path)
    monkeypatch.setattr(externaldb, "_filaments_cache", None)
    monkeypatch.setattr(
        bambustore.httpx,
        "AsyncClient",
        lambda **kwargs: client(transport=httpx.MockTransport(fake.answer), **kwargs),
    )
    return fake


def set_clock(monkeypatch: pytest.MonkeyPatch, hours: float) -> None:
    now = datetime.datetime(2027, 1, 1, tzinfo=datetime.timezone.utc) + datetime.timedelta(hours=hours)
    monkeypatch.setattr(bambustore, "_now", lambda: now)


@pytest.mark.asyncio
async def test_reads_one_page_per_step_and_each_once_a_day(store: Store, monkeypatch: pytest.MonkeyPatch):
    set_clock(monkeypatch, 0)
    await bambustore.sync_step()
    assert bambustore.get_catalog().pending == 2
    for _ in range(5):
        await bambustore.sync_step()
    assert store.requests == ["/sitemap_products_1.xml", "/products/pla-a", "/products/pla-b"]
    catalog = bambustore.get_catalog()
    assert (catalog.pending, [p.name for p in catalog.products]) == (0, ["PLA A", "PLA B"])

    set_clock(monkeypatch, 25)
    await bambustore.sync_step()
    assert store.requests[3:] == ["/sitemap_products_1.xml"]


@pytest.mark.asyncio
async def test_pauses_when_refused_and_keeps_data(store: Store, monkeypatch: pytest.MonkeyPatch):
    set_clock(monkeypatch, 0)
    for _ in range(2):
        await bambustore.sync_step()
    store.status["/products/pla-b"] = 429
    await bambustore.sync_step()
    set_clock(monkeypatch, 5)
    await bambustore.sync_step()
    assert store.requests[2:] == ["/products/pla-b"]
    catalog = bambustore.get_catalog()
    assert catalog.paused_until is not None
    assert [p.name for p in catalog.products] == ["PLA A"]

    store.status.clear()
    set_clock(monkeypatch, 7)
    await bambustore.sync_step()
    assert [p.name for p in bambustore.get_catalog().products] == ["PLA A", "PLA B"]


@pytest.mark.asyncio
async def test_missing_page_does_not_hold_up_the_others(store: Store, monkeypatch: pytest.MonkeyPatch):
    set_clock(monkeypatch, 0)
    store.status["/products/pla-a"] = 404
    for _ in range(4):
        await bambustore.sync_step()
    assert store.requests == ["/sitemap_products_1.xml", "/products/pla-a", "/products/pla-b"]


@pytest.mark.asyncio
async def test_refresh_reads_only_the_page_asked_for(store: Store, monkeypatch: pytest.MonkeyPatch):
    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr(bambustore.asyncio, "sleep", sleep)
    set_clock(monkeypatch, 0)
    for _ in range(3):
        await bambustore.sync_step()
    store.pages["/products/pla-b"] = page("PLA B", [variant("PLA B - Blue (10600) / Refill / 1kg", price=9.99)])

    # Just read, so there is nothing new to get.
    await bambustore.refresh_product("pla-b")
    assert len(store.requests) == 3

    set_clock(monkeypatch, 1)
    await bambustore.refresh_product("pla-b")
    assert store.requests[3:] == ["/products/pla-b"]
    assert waits == []
    price = [p.colors[0].variants[0].price for p in bambustore.get_catalog().products]
    assert price == [16.99, 9.99]

    # The next one right after it is spaced out.
    await bambustore.refresh_product("pla-a")
    assert waits == [5]

    with pytest.raises(bambustore.UnknownProductError):
        await bambustore.refresh_product("../cart")
    assert len(store.requests) == 5


@pytest.mark.asyncio
async def test_failed_refresh_keeps_data(store: Store, monkeypatch: pytest.MonkeyPatch):
    set_clock(monkeypatch, 0)
    for _ in range(3):
        await bambustore.sync_step()
    set_clock(monkeypatch, 1)
    store.status["/products/pla-a"] = 500
    with pytest.raises(bambustore.RefreshError):
        await bambustore.refresh_product("pla-a")
    catalog = bambustore.get_catalog()
    assert catalog.paused_until is None
    assert len(catalog.products) == 2

    # Too many requests pause everything, further refreshes included.
    set_clock(monkeypatch, 2)
    store.status["/products/pla-a"] = 429
    await bambustore.refresh_product("pla-a")
    await bambustore.refresh_product("pla-b")
    assert len(store.requests) == 5
    catalog = bambustore.get_catalog()
    assert catalog.paused_until is not None
    assert len(catalog.products) == 2


@pytest.mark.asyncio
async def test_refresh_and_sync_do_not_undo_each_other(store: Store, monkeypatch: pytest.MonkeyPatch):
    set_clock(monkeypatch, 0)
    for _ in range(2):
        await bambustore.sync_step()
    set_clock(monkeypatch, 1)
    await asyncio.gather(bambustore.refresh_product("pla-a"), bambustore.sync_step())
    assert len(store.requests) == 4
    products = bambustore.get_catalog().products
    assert [p.name for p in products] == ["PLA A", "PLA B"]
    assert products[0].fetched == bambustore._now()  # noqa: SLF001


def test_off_by_default(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("BAMBU_STORE_URL", raising=False)
    assert bambustore.get_catalog().enabled is False
