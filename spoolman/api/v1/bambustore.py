"""Bambu Lab store API."""

from fastapi import APIRouter

from spoolman.bambustore import StoreCatalog, get_catalog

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
