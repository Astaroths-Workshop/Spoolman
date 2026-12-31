"""Takes a spool off the list of ordered Bambu Lab filaments when it arrives."""

import asyncio
import json
import logging
import re

from sqlalchemy.ext.asyncio import AsyncSession

from spoolman import bambustore
from spoolman.database import models, setting
from spoolman.exceptions import ItemNotFoundError
from spoolman.settings import parse_setting

logger = logging.getLogger(__name__)

ORDERS = parse_setting("bambu_orders")

# Several spools are often added at once, and each has to see what the one before it left.
_lock = asyncio.Lock()


def _name_key(material: str | None, name: str | None) -> str:
    return re.sub(r"[^a-z0-9+]", "", f"{material} {name}".lower())


def _is_color(color: bambustore.StoreColor, filament: models.Filament) -> bool:
    """Tell whether a filament is this store color, by the same rules as the client's range.ts."""
    if filament.external_id:
        return filament.external_id in color.external_ids
    if not color.material or not color.external_name:
        return False
    return _name_key(filament.material, filament.name) == _name_key(color.material, color.external_name)


async def _take_off(db: AsyncSession, filament: models.Filament) -> None:
    try:
        orders = json.loads((await setting.get(db, ORDERS)).value)
    except ItemNotFoundError:
        return
    if not orders:
        return
    for product in bambustore.get_catalog().products:
        for color in product.colors:
            if not _is_color(color, filament):
                continue
            # A spool doesn't say how it was packaged, so with both on order the first one is taken.
            url = next((v.url for v in color.variants if orders.get(v.url)), None)
            if url is None:
                continue
            orders[url] -= 1
            if orders[url] <= 0:
                del orders[url]
            await setting.update(db=db, definition=ORDERS, value=json.dumps(orders))
            return


async def spool_arrived(db: AsyncSession, spool: models.Spool) -> None:
    """Count a new, full Bambu Lab spool as one that was on order.

    Call this after the spool is committed. It never fails: the spool matters more than the list.
    """
    vendor = spool.filament.vendor
    if spool.used_weight or spool.archived or vendor is None:
        return
    if not re.fullmatch(r"bambu(\s*lab)?", vendor.name.strip(), re.IGNORECASE):
        return
    try:
        async with _lock:
            await _take_off(db, spool.filament)
    except Exception:
        # No rollback: it would unload the spool that the caller is about to return.
        logger.exception("Failed to take spool %s off the ordered filaments.", spool.id)
