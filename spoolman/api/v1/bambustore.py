"""Bambu Lab store API."""

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from spoolman.api.v1.models import Message
from spoolman.bambustore import RefreshError, StoreCatalog, UnknownProductError, get_catalog, refresh_product

router = APIRouter(
    prefix="/bambu-store",
    tags=["bambu-store"],
)


@router.get(
    "",
    name="Get the Bambu Lab store's filament range",
    response_model_exclude_none=True,
)
def catalog() -> StoreCatalog:
    """Get the filaments the Bambu Lab store lists, as last read from the store."""
    return get_catalog()


@router.post(
    "/{slug}/refresh",
    name="Read a product from the Bambu Lab store again",
    description=(
        "Read one product page now instead of waiting for the daily sync, and get the updated range. "
        "Nothing is read if the page is less than a minute old, or while syncing is paused (see paused_until)."
    ),
    response_model=StoreCatalog,
    response_model_exclude_none=True,
    responses={404: {"model": Message}, 502: {"model": Message}},
)
async def refresh(slug: str) -> StoreCatalog | JSONResponse:
    """Read one product from the store again."""
    try:
        await refresh_product(slug)
    except UnknownProductError:
        return JSONResponse(status_code=404, content={"message": f"The store has no filament product {slug}."})
    except RefreshError:
        return JSONResponse(status_code=502, content={"message": f"Could not read the store page of {slug}."})
    return get_catalog()
