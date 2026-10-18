"""Bake San Francisco's terrain and buildings into one small binary for the flyover.

The map's wireframe overlay and the "next venue" flight both draw from this file. It is
built offline because the inputs are hundreds of megabytes (USGS 3DEP tiles, and the full
DataSF "Building Footprints" GeoJSON export, both under MARINA_DEM_DIR's parent) and the
answer never changes. Fetch the buildings with:

    curl -L -o ~/geodata/sf_buildings_full/building_footprints.geojson \
        'https://data.sfgov.org/api/geospatial/ynuv-fyni?method=export&format=GeoJSON'

Coordinates are a local metric frame: Web Mercator metres relative to ORIGIN, scaled by
cos(ORIGIN latitude) so one unit is very nearly one true metre across the city. The
browser applies the same transform (static/js/modules/cityscape.js), which is what lets
the overlay sit exactly on Leaflet's Web Mercator map.

Layout, little-endian, every Int16 section starting on an even offset:

    0   char[4]   b'SFWG'
    4   uint32    version (1)
    8   float64   origin lat
    16  float64   origin lng
    24  float32   coordinate unit, metres (0.5)
    28  float32   height unit, metres (0.1)
    32  int32     terrain grid x0, metres
    36  int32     terrain grid y0, metres
    40  float32   terrain grid step, metres
    44  uint32    terrain grid nx
    48  uint32    terrain grid ny
    52  uint32    building count
    56  uint32    footprint vertex count
    60  uint32    reserved
    64  int16     terrain heights [ny][nx], south row first, height units
        int16     building base [n], height units
        int16     building top  [n], height units
        int16     footprint xy  [2 * vertices], coordinate units
        uint8     vertices per building [n]

Buildings are sorted tallest (above ground) first, so a renderer can draw a skyline from a
prefix. Roofs come from the Pictometry 2010 building masses (p2010_zmaxn88ft). About 32k
footprints have no mass, and those (plus any whose mass roof sits below our ground) use the
2010 LiDAR zonal maximum height above ground (hgt_maxcm) instead, which agrees with the
Pictometry height to a median of ~0m where both exist. Anything newer than 2010
(Salesforce Tower) is absent.
"""

import json
import math
import os
import struct

import numpy as np
from django.conf import settings
from django.core.management.base import BaseCommand

from apps.marina_views.panorama import NATIVE_DEG, _read_mosaic

#: Must match ORIGIN in static/js/modules/cityscape.js.
ORIGIN = (37.7735, -122.4300)
EARTH_R = 6378137.0  # EPSG:3857 sphere, the same one Leaflet projects onto

BOUNDS = (-122.5300, 37.7000, -122.3500, 37.8400)  # w, s, e, n
GRID_STEP_M = 40.0
COORD_UNIT = 0.5
HEIGHT_UNIT = 0.1
FEET_TO_M = 0.3048

#: Footprints are drawn as lines on a phone; sub-metre wiggle is invisible and costly.
SIMPLIFY_M = 1.2
MIN_AREA_M2 = 30.0
MIN_HEIGHT_M = 2.5
MAX_HEIGHT_M = 330.0

#: Hand-fixed heights above ground, by area_id. The transmitter building under Sutro Tower
#: has no Pictometry mass and its LiDAR maximum is the tower overhead (200m); it is really
#: about the height of a three-storey house.
HEIGHT_OVERRIDES_M = {'1431': 50 * FEET_TO_M}
#: Footprints left out, by area_id: LiDAR prisms of Sutro Tower itself, which landmarks.js
#: draws properly in orange and which these would bury in green.
EXCLUDE = {'9087', '62170', '168289'}

DEFAULT_OUT = os.path.join(
    os.path.dirname(__file__), '..', '..', 'static', 'data', 'sf_cityscape.bin')
BUILDINGS_FILE = os.path.join('sf_buildings_full', 'building_footprints.geojson')


def _merc(lat, lng):
    x = EARTH_R * np.radians(lng)
    y = EARTH_R * np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))
    return x, y


_X0, _Y0 = _merc(np.float64(ORIGIN[0]), np.float64(ORIGIN[1]))
_K = math.cos(math.radians(ORIGIN[0]))


def to_local(lat, lng):
    x, y = _merc(np.asarray(lat, dtype=np.float64), np.asarray(lng, dtype=np.float64))
    return (x - _X0) * _K, (y - _Y0) * _K


def to_latlng(x, y):
    mx = np.asarray(x, dtype=np.float64) / _K + _X0
    my = np.asarray(y, dtype=np.float64) / _K + _Y0
    lng = np.degrees(mx / EARTH_R)
    lat = np.degrees(2 * np.arctan(np.exp(my / EARTH_R)) - np.pi / 2)
    return lat, lng


class Dem:
    """Native-resolution elevation over the bake bounds, sampled bilinearly."""

    def __init__(self):
        w, s, e, n = BOUNDS
        self.west, self.north = w, n
        self.data = _read_mosaic(w, s, e, n, 1)

    def sample(self, lat, lng):
        col = (np.asarray(lng) - self.west) / NATIVE_DEG - 0.5
        row = (self.north - np.asarray(lat)) / NATIVE_DEG - 0.5
        rows, cols = self.data.shape
        c0 = np.clip(np.floor(col).astype(int), 0, cols - 2)
        r0 = np.clip(np.floor(row).astype(int), 0, rows - 2)
        fc = np.clip(col - c0, 0, 1)
        fr = np.clip(row - r0, 0, 1)
        d = self.data
        top = d[r0, c0] * (1 - fc) + d[r0, c0 + 1] * fc
        bot = d[r0 + 1, c0] * (1 - fc) + d[r0 + 1, c0 + 1] * fc
        return np.maximum(top * (1 - fr) + bot * fr, 0.0)


def simplify(points, tolerance):
    """Douglas-Peucker on an open ring (closing point already removed)."""
    if len(points) <= 3:
        return points
    # Split the ring at its farthest-apart pair so the polyline version applies.
    far = int(np.argmax(np.sum((points - points[0]) ** 2, axis=1)))
    a = _dp(points[:far + 1], tolerance)
    b = _dp(np.vstack([points[far:], points[:1]]), tolerance)
    return np.vstack([a[:-1], b[:-1]])


def _dp(line, tolerance):
    keep = np.zeros(len(line), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(line) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        seg = line[j] - line[i]
        length = math.hypot(seg[0], seg[1])
        rel = line[i + 1:j] - line[i]
        if length < 1e-9:
            dist = np.hypot(rel[:, 0], rel[:, 1])
        else:
            dist = np.abs(rel[:, 0] * seg[1] - rel[:, 1] * seg[0]) / length
        k = int(np.argmax(dist))
        if dist[k] > tolerance:
            mid = i + 1 + k
            keep[mid] = True
            stack.append((i, mid))
            stack.append((mid, j))
    return line[keep]


def iter_features(path, chunk=1 << 20):
    """Yield features from a FeatureCollection without loading the whole file.

    The DataSF export is ~320MB on one logical line; json.load on it needs more memory than
    the server has. raw_decode each feature out of a sliding buffer instead.
    """
    decoder = json.JSONDecoder()
    with open(path, encoding='utf-8') as handle:
        buf = handle.read(chunk)
        i = buf.index('[', buf.index('"features"')) + 1
        while True:
            while True:
                while i < len(buf) and buf[i] in ' \t\r\n,':
                    i += 1
                if i < len(buf) and buf[i] == ']':
                    return
                try:
                    feature, j = decoder.raw_decode(buf, i)
                    break
                except ValueError:
                    more = handle.read(chunk)
                    if not more:
                        raise
                    buf, i = buf[i:] + more, 0
            yield feature
            i = j


def _number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return math.nan


def ring_area(points):
    x, y = points[:, 0], points[:, 1]
    return 0.5 * abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


class Command(BaseCommand):
    help = 'Bake SF terrain + building footprints into static/data/sf_cityscape.bin'

    def add_arguments(self, parser):
        parser.add_argument('--out', default=DEFAULT_OUT)
        parser.add_argument(
            '--buildings', help='DataSF Building Footprints GeoJSON export (default: '
            f'MARINA_DEM_DIR/../{BUILDINGS_FILE})')

    def handle(self, *args, **opts):
        out = os.path.normpath(opts['out'])
        buildings = os.path.normpath(opts['buildings'] or os.path.join(
            str(settings.MARINA_DEM_DIR), '..', BUILDINGS_FILE))

        self.stdout.write('Reading DEM…')
        dem = Dem()

        nx, ny, gx0, gy0, heights = self.terrain(dem)
        self.stdout.write(f'Terrain grid {nx}x{ny} at {GRID_STEP_M:.0f}m')

        bases, tops, rings = self.buildings(dem, buildings)
        self.stdout.write(f'{len(rings)} buildings, {sum(len(r) for r in rings)} vertices')

        order = np.argsort(-(tops - bases), kind='stable')
        counts = np.array([len(rings[i]) for i in order], dtype=np.uint8)
        xy = np.vstack([rings[i] for i in order])
        xy_q = np.round(xy / COORD_UNIT).astype(np.int16)

        header = struct.pack(
            '<4sIddffiifIIIII', b'SFWG', 1, ORIGIN[0], ORIGIN[1], COORD_UNIT, HEIGHT_UNIT,
            gx0, gy0, GRID_STEP_M, nx, ny, len(order), len(xy), 0)
        assert len(header) == 64

        os.makedirs(os.path.dirname(out), exist_ok=True)
        tmp = out + '.tmp'
        with open(tmp, 'wb') as handle:
            handle.write(header)
            handle.write(heights.astype('<i2').tobytes())
            handle.write(np.round(bases[order] / HEIGHT_UNIT).astype('<i2').tobytes())
            handle.write(np.round(tops[order] / HEIGHT_UNIT).astype('<i2').tobytes())
            handle.write(xy_q.astype('<i2').tobytes())
            handle.write(counts.tobytes())
        os.replace(tmp, out)
        self.stdout.write(self.style.SUCCESS(f'Wrote {out} ({os.path.getsize(out) / 1e6:.2f} MB)'))

    def terrain(self, dem):
        w, s, e, n = BOUNDS
        xa, ya = to_local([s, n], [w, e])
        gx0 = int(math.floor(xa[0] / GRID_STEP_M) * GRID_STEP_M)
        gy0 = int(math.floor(ya[0] / GRID_STEP_M) * GRID_STEP_M)
        nx = int(math.ceil((xa[1] - gx0) / GRID_STEP_M)) + 1
        ny = int(math.ceil((ya[1] - gy0) / GRID_STEP_M)) + 1
        gx, gy = np.meshgrid(gx0 + np.arange(nx) * GRID_STEP_M, gy0 + np.arange(ny) * GRID_STEP_M)
        lat, lng = to_latlng(gx, gy)
        heights = np.round(dem.sample(lat, lng) / HEIGHT_UNIT)
        return nx, ny, gx0, gy0, heights

    def buildings(self, dem, path):
        rings, roofs, lidar, centroids, ids = [], [], [], [], []
        for feature in iter_features(path):
            geometry = feature.get('geometry')
            if not geometry:
                continue
            props = feature['properties']
            if props.get('area_id') in EXCLUDE:
                continue
            roof = _number(props.get('p2010_zmaxn88ft')) * FEET_TO_M
            above = _number(props.get('hgt_maxcm')) / 100
            if math.isnan(roof) and math.isnan(above):
                continue
            polys = geometry['coordinates']
            if geometry['type'] == 'Polygon':
                polys = [polys]
            for poly in polys:
                outer = np.asarray(poly[0], dtype=np.float64)
                if len(outer) < 4:
                    continue
                x, y = to_local(outer[:, 1], outer[:, 0])
                pts = np.column_stack([x, y])
                if np.allclose(pts[0], pts[-1]):
                    pts = pts[:-1]
                if ring_area(pts) < MIN_AREA_M2:
                    continue
                tolerance = SIMPLIFY_M
                ring = simplify(pts, tolerance)
                while len(ring) > 255:
                    tolerance *= 2
                    ring = simplify(pts, tolerance)
                if len(ring) < 3:
                    continue
                rings.append(ring)
                roofs.append(roof)
                lidar.append(above)
                ids.append(props.get('area_id'))
                centroids.append(pts.mean(axis=0))

        centroids = np.asarray(centroids)
        lat, lng = to_latlng(centroids[:, 0], centroids[:, 1])
        bases = dem.sample(lat, lng)
        heights = np.asarray(roofs) - bases
        # No Pictometry mass, or one whose roof is below our ground: use the LiDAR height.
        fallback = ~(heights >= MIN_HEIGHT_M)
        heights[fallback] = np.asarray(lidar)[fallback]
        self.stdout.write(f'{int(fallback.sum())} footprints use the LiDAR height')
        for i, area_id in enumerate(ids):
            if area_id in HEIGHT_OVERRIDES_M:
                heights[i] = HEIGHT_OVERRIDES_M[area_id]
        heights = np.nan_to_num(heights, nan=0.0)

        keep = heights >= MIN_HEIGHT_M
        bases = bases[keep]
        tops = bases + np.minimum(heights[keep], MAX_HEIGHT_M)
        rings = [r for r, k in zip(rings, keep) if k]
        return bases, tops, rings
