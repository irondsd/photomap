import { useEffect, useRef } from "react";
import { Map as MlMap, Marker, NavigationControl } from "maplibre-gl";
import { collapseAttribution, setMapTheme } from "./map";

/**
 * Small map with a pin, for the viewer's info panel. Moves instead of reloading between photos.
 * Dark, like the viewer around it, whatever the app's theme. `still` is only a picture: no dragging or zooming.
 */
export function MiniMap({ lat, lon, still = false }: { lat: number; lon: number; still?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const pin = useRef<Marker | null>(null);

  useEffect(() => {
    const m = new MlMap({
      container: el.current!,
      center: [lon, lat],
      zoom: 13,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      // The panel scrolls; the wheel shouldn't get stuck zooming the map.
      scrollZoom: false,
      interactive: !still,
    });
    m.touchZoomRotate.disableRotation();
    setMapTheme(m, true);
    collapseAttribution(m);
    if (!still) m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#e8590c";
    pin.current = new Marker({ color: accent }).setLngLat([lon, lat]).addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the map is created once; the effect below follows lat/lon.
  }, []);

  useEffect(() => {
    pin.current?.setLngLat([lon, lat]);
    map.current?.jumpTo({ center: [lon, lat] });
  }, [lat, lon]);

  return <div ref={el} className="minimap" />;
}
