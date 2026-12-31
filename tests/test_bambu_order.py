"""Tests for taking arrived spools off the ordered Bambu Lab filaments.

Needs a real session, so like test_tag_autocreate.py it brings its own in-memory database.
"""

import asyncio
import json
from collections.abc import AsyncGenerator
from datetime import datetime, timezone
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from spoolman import bambustore
from spoolman.api.v1.models import Spool
from spoolman.bambustore import StoreCatalog, StoreColor, StoreProduct, StoreVariant
from spoolman.database import filament, models, setting, spool, vendor
from spoolman.database.bambu_order import ORDERS
from spoolman.database.tag import create_spool_from_decoded_tag
from spoolman.tags.decode import DecodedTag


def color(name: str) -> StoreColor:
    return StoreColor(
        code="10000",
        name=name,
        material="PLA",
        external_name=name,
        external_ids=[f"bambulab_pla_{name}"],
        variants=[
            StoreVariant(packaging=p, available=True, url=f"{name}/{p}")  # pyright: ignore[reportArgumentType]
            for p in ("refill", "spool")
        ],
    )


@pytest.fixture(autouse=True)
def catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    product = StoreProduct(
        slug="pla",
        name="PLA",
        url="",
        fetched=datetime.now(tz=timezone.utc),
        colors=[color("Black"), color("Red")],
    )
    monkeypatch.setattr(bambustore, "get_catalog", lambda: StoreCatalog(enabled=True, pending=0, products=[product]))


@pytest_asyncio.fixture
async def sessions(tmp_path: Path) -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/test.db")
    async with engine.begin() as conn:
        await conn.run_sync(models.Base.metadata.create_all)
    yield async_sessionmaker(engine, autocommit=False, autoflush=True, expire_on_commit=False)
    await engine.dispose()


async def order(sessions: async_sessionmaker[AsyncSession], counts: dict[str, int]) -> None:
    async with sessions() as db:
        await setting.update(db=db, definition=ORDERS, value=json.dumps(counts))


async def ordered(sessions: async_sessionmaker[AsyncSession]) -> dict[str, int]:
    async with sessions() as db:
        return json.loads((await setting.get(db, ORDERS)).value)


async def add_filament(
    sessions: async_sessionmaker[AsyncSession],
    name: str,
    *,
    maker: str = "Bambu Lab",
    external_id: str | None = None,
) -> int:
    async with sessions() as db:
        maker_id = (await vendor.create(db=db, name=maker)).id
        item = await filament.create(
            db=db,
            density=1.24,
            diameter=1.75,
            weight=1000,
            name=name,
            material="PLA",
            vendor_id=maker_id,
            external_id=external_id,
        )
        return item.id


async def add_spool(sessions: async_sessionmaker[AsyncSession], filament_id: int, **values: float | bool) -> Spool:
    # As the endpoint does it, including the answer it builds afterwards.
    async with sessions() as db:
        return Spool.from_db(await spool.create(db=db, filament_id=filament_id, **values))  # pyright: ignore[reportArgumentType]


@pytest.mark.asyncio
async def test_each_new_spool_takes_one_off(sessions: async_sessionmaker[AsyncSession]):
    await order(sessions, {"Black/refill": 1, "Black/spool": 1, "Red/spool": 2})
    black = await add_filament(sessions, "whatever", external_id="bambulab_pla_Black")
    red = await add_filament(sessions, "red")
    await add_spool(sessions, black)
    assert await ordered(sessions) == {"Black/spool": 1, "Red/spool": 2}
    await add_spool(sessions, red)
    await add_spool(sessions, black)
    assert await ordered(sessions) == {"Red/spool": 1}
    # More than were ordered.
    await add_spool(sessions, black)
    assert await ordered(sessions) == {"Red/spool": 1}


@pytest.mark.asyncio
async def test_spools_added_at_once_are_all_counted(sessions: async_sessionmaker[AsyncSession]):
    await order(sessions, {"Black/refill": 9})
    black = await add_filament(sessions, "Black")
    await asyncio.gather(*(add_spool(sessions, black) for _ in range(5)))
    assert await ordered(sessions) == {"Black/refill": 4}


@pytest.mark.asyncio
async def test_other_spools_did_not_come_from_the_order(sessions: async_sessionmaker[AsyncSession]):
    await order(sessions, {"Black/refill": 2})
    black = await add_filament(sessions, "Black")
    await add_spool(sessions, black, used_weight=300)
    await add_spool(sessions, black, archived=True)
    await add_spool(sessions, await add_filament(sessions, "Black", maker="Other"))
    await add_spool(sessions, await add_filament(sessions, "Black", external_id="bambulab_petg_Black"))
    assert await ordered(sessions) == {"Black/refill": 2}


@pytest.mark.asyncio
async def test_a_spool_created_from_its_tag_counts_too(sessions: async_sessionmaker[AsyncSession]):
    await order(sessions, {"Red/refill": 1})
    decoded = DecodedTag(material="PLA", name="Red", vendor_name="Bambu Lab", weight=1000.0)
    async with sessions() as db:
        await create_spool_from_decoded_tag(db=db, uid="04A2B3C4D5E601", tag_format="bambu", decoded=decoded)
    assert await ordered(sessions) == {}


@pytest.mark.asyncio
async def test_a_broken_list_does_not_stop_the_spool(
    sessions: async_sessionmaker[AsyncSession], monkeypatch: pytest.MonkeyPatch
):
    black = await add_filament(sessions, "Black")
    assert (await add_spool(sessions, black)).id  # nothing was ever ordered
    await order(sessions, {"Black/refill": 1})

    def fail() -> StoreCatalog:
        raise OSError

    monkeypatch.setattr(bambustore, "get_catalog", fail)
    assert (await add_spool(sessions, black)).filament.name == "Black"
    assert await ordered(sessions) == {"Black/refill": 1}
