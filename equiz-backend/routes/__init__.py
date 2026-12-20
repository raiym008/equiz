import importlib.util
import os

# Ескі routes.py модулін өзгеріссіз сақтай отырып, routes папкасымен бірге жүктеу
_legacy_routes_path = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "routes.py"
)
_spec = importlib.util.spec_from_file_location("_legacy_routes", _legacy_routes_path)
if _spec is None or _spec.loader is None:
    raise ImportError(f"Cannot load legacy routes module from {_legacy_routes_path}")
_legacy_routes = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_legacy_routes)

router = _legacy_routes.router
